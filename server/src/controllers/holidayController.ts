import { Request, Response } from 'express';
import { prisma } from '../utils/prisma';

const WEEKDAY_MAP: Record<string, number> = {
  SUNDAY: 0,
  MONDAY: 1,
  TUESDAY: 2,
  WEDNESDAY: 3,
  THURSDAY: 4,
  FRIDAY: 5,
  SATURDAY: 6,
};

const MONTH_MAP: Record<string, number> = {
  january: 0, february: 1, march: 2, april: 3, may: 4, june: 5,
  july: 6, august: 7, september: 8, october: 9, november: 10, december: 11,
};

function getWeeklyOffDayIndex(weeklyOffDay?: string | null): number {
  const key = String(weeklyOffDay || 'SUNDAY').toUpperCase();
  return WEEKDAY_MAP[key] ?? 0;
}

// Helper to calculate exact Net Working Days (Total days - configured weekly off day - declared holidays / class leaves without double counting)
export async function calculateNetWorkingDaysForMonth(academicMonthId: string, classId?: string): Promise<number> {
  const month = await prisma.academicMonth.findUnique({
    where: { id: academicMonthId },
    include: { academicYear: true },
  });
  if (!month) return 23;

  const monthIdx = MONTH_MAP[month.monthName.toLowerCase()] ?? 6;
  const totalDaysInMonth = new Date(Date.UTC(month.year, monthIdx + 1, 0)).getUTCDate();
  const weeklyOffIdx = getWeeklyOffDayIndex(month.academicYear?.weeklyOffDay);

  // Fetch all declared holidays affecting working days for this academic year
  const declaredHolidays = await prisma.institutionHoliday.findMany({
    where: {
      academicYearId: month.academicYearId,
      affectsWorkingDays: true,
    },
  });

  // Filter holidays: apply college-wide holidays OR class-specific leaves matching classId
  const applicableHolidays = declaredHolidays.filter((h) => {
    if (h.type && h.type.startsWith('CLASS_LEAVE:')) {
      const targetClassId = h.type.split(':')[1];
      return classId ? targetClassId === classId : false;
    }
    return true; // College-wide holiday
  });

  let workingDaysCount = 0;

  for (let dayNum = 1; dayNum <= totalDaysInMonth; dayNum++) {
    const dateObj = new Date(Date.UTC(month.year, monthIdx, dayNum, 12, 0, 0));
    const isWeeklyOff = dateObj.getUTCDay() === weeklyOffIdx;

    const dayStr = dayNum < 10 ? `0${dayNum}` : `${dayNum}`;
    const monthNumStr = (monthIdx + 1) < 10 ? `0${monthIdx + 1}` : `${monthIdx + 1}`;
    const fullDateStr = `${month.year}-${monthNumStr}-${dayStr}`;

    // Check if date falls inside any applicable holiday range
    const isDeclaredHoliday = applicableHolidays.some(
      (h) => fullDateStr >= h.startDate && fullDateStr <= h.endDate
    );

    // Count day ONLY if it is NOT weekly off and NOT a declared holiday
    if (!isWeeklyOff && !isDeclaredHoliday) {
      workingDaysCount++;
    }
  }

  // Update workingDays in database for consistency if general calculation
  if (!classId && month.workingDays !== workingDaysCount) {
    await prisma.academicMonth.update({
      where: { id: month.id },
      data: { workingDays: workingDaysCount },
    });
  }

  return workingDaysCount;
}

export const getHolidays = async (req: Request, res: Response) => {
  try {
    const { monthId, yearId, classId } = req.query;
    const where: any = {};
    if (yearId) where.academicYearId = String(yearId);

    const [holidays, classes] = await Promise.all([
      prisma.institutionHoliday.findMany({
        where,
        include: { academicMonth: true },
        orderBy: { startDate: 'asc' },
      }),
      prisma.class.findMany({ select: { id: true, name: true } }),
    ]);

    const classNameMap = new Map(classes.map((c) => [c.id, c.name]));

    let filtered = holidays;

    // Match by overlapping date range for the selected month (catches multi-month leaves too)
    if (monthId) {
      const month = await prisma.academicMonth.findUnique({ where: { id: String(monthId) } });
      if (month) {
        const monthIdx = MONTH_MAP[month.monthName.toLowerCase()] ?? 6;
        const startStr = new Date(Date.UTC(month.year, monthIdx, 1)).toISOString().split('T')[0];
        const endStr = new Date(Date.UTC(month.year, monthIdx + 1, 0)).toISOString().split('T')[0];
        filtered = filtered.filter(
          (h) => h.monthId === String(monthId) || (h.startDate <= endStr && h.endDate >= startStr)
        );
      } else {
        filtered = filtered.filter((h) => h.monthId === String(monthId));
      }
    }

    if (classId) {
      filtered = filtered.filter(
        (h) => !h.type.startsWith('CLASS_LEAVE:') || h.type === `CLASS_LEAVE:${classId}`
      );
    }

    const enriched = filtered.map((h) => {
      if (h.type && h.type.startsWith('CLASS_LEAVE:')) {
        const targetClassId = h.type.split(':')[1];
        return {
          ...h,
          isClassSpecific: true,
          targetClassId,
          targetClassName: classNameMap.get(targetClassId) || 'Unknown Class',
        };
      }
      return { ...h, isClassSpecific: false, targetClassId: null, targetClassName: null };
    });

    res.json(enriched);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch holidays' });
  }
};

export const createHoliday = async (req: Request, res: Response) => {
  try {
    const { title, startDate, endDate, type, academicYearId, monthId, classId } = req.body;

    if (!title || !startDate || !endDate || !academicYearId) {
      return res.status(400).json({ error: 'Title, Start Date, End Date, and Academic Year are required' });
    }

    const cleanStart = String(startDate).trim();
    const cleanEnd = String(endDate).trim();
    if (cleanStart > cleanEnd) {
      return res.status(400).json({ error: 'Start Date cannot be after End Date' });
    }

    const holidayType = classId ? `CLASS_LEAVE:${classId}` : (type || 'HOLIDAY');

    const holiday = await prisma.institutionHoliday.create({
      data: {
        title: String(title).trim(),
        startDate: cleanStart,
        endDate: cleanEnd,
        type: holidayType,
        academicYearId,
        monthId: monthId || undefined,
        affectsWorkingDays: true,
      },
    });

    // Recalculate net working days for all months in academic year
    const months = await prisma.academicMonth.findMany({
      where: { academicYearId },
    });
    for (const m of months) {
      await calculateNetWorkingDaysForMonth(m.id);
    }

    res.status(201).json(holiday);
  } catch (error: any) {
    res.status(400).json({ error: error.message || 'Failed to create holiday' });
  }
};

export const deleteHoliday = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const holiday = await prisma.institutionHoliday.findUnique({ where: { id } });
    if (!holiday) return res.status(404).json({ error: 'Holiday not found' });

    await prisma.institutionHoliday.delete({ where: { id } });

    // Recalculate net working days for all months in academic year
    const months = await prisma.academicMonth.findMany({
      where: { academicYearId: holiday.academicYearId },
    });
    for (const m of months) {
      await calculateNetWorkingDaysForMonth(m.id);
    }

    res.json({ message: 'Holiday removed and net working days updated successfully' });
  } catch (error: any) {
    res.status(400).json({ error: error.message || 'Failed to delete holiday' });
  }
};

// Full Month Calendar Grid API Endpoint
export const getCalendarMonthGrid = async (req: Request, res: Response) => {
  try {
    const { monthId, classId } = req.query;

    let month = monthId
      ? await prisma.academicMonth.findUnique({ where: { id: String(monthId) }, include: { academicYear: true } })
      : await prisma.academicMonth.findFirst({ orderBy: [{ year: 'desc' }], include: { academicYear: true } });

    if (!month) {
      return res.status(404).json({ error: 'Academic Month not found' });
    }

    const weeklyOffDayName = (month.academicYear?.weeklyOffDay || 'SUNDAY').toUpperCase();
    const weeklyOffIdx = getWeeklyOffDayIndex(weeklyOffDayName);
    const weeklyOffLabel = `${weeklyOffDayName.charAt(0)}${weeklyOffDayName.slice(1).toLowerCase()} Weekly Off`;

    // Ensure net working days are updated
    const netWorkingDays = await calculateNetWorkingDaysForMonth(month.id, classId ? String(classId) : undefined);

    const monthIdx = MONTH_MAP[month.monthName.toLowerCase()] ?? 6;
    const totalDaysInMonth = new Date(Date.UTC(month.year, monthIdx + 1, 0)).getUTCDate();
    const firstDayWeekday = new Date(Date.UTC(month.year, monthIdx, 1, 12, 0, 0)).getUTCDay(); // 0 = Sun, 1 = Mon ...

    const monthStartStr = `${month.year}-${String(monthIdx + 1).padStart(2, '0')}-01`;
    const monthEndStr = `${month.year}-${String(monthIdx + 1).padStart(2, '0')}-${String(totalDaysInMonth).padStart(2, '0')}`;

    const [declaredHolidays, classes, sessionGroups] = await Promise.all([
      prisma.institutionHoliday.findMany({
        where: { academicYearId: month.academicYearId },
      }),
      prisma.class.findMany({ select: { id: true, name: true } }),
      prisma.attendanceSession.groupBy({
        by: ['date'],
        where: {
          date: { gte: monthStartStr, lte: monthEndStr },
          ...(classId ? { classId: String(classId) } : {}),
        },
        _count: { _all: true },
      }),
    ]);
    const classNameMap = new Map(classes.map((c) => [c.id, c.name]));
    const sessionsByDate = new Map(sessionGroups.map((g) => [g.date, g._count._all]));

    const calendarDays: any[] = [];
    let sundayCount = 0;
    let hostelLeaveCount = 0;
    let holidayCount = 0;

    for (let dayNum = 1; dayNum <= totalDaysInMonth; dayNum++) {
      const dateObj = new Date(Date.UTC(month.year, monthIdx, dayNum, 12, 0, 0));
      const dayStr = dayNum < 10 ? `0${dayNum}` : `${dayNum}`;
      const monthNumStr = (monthIdx + 1) < 10 ? `0${monthIdx + 1}` : `${monthIdx + 1}`;
      const fullDateStr = `${month.year}-${monthNumStr}-${dayStr}`;

      const isWeeklyOff = dateObj.getUTCDay() === weeklyOffIdx;
      if (isWeeklyOff) sundayCount++;

      const matchingAll = declaredHolidays.filter(
        (h) => fullDateStr >= h.startDate && fullDateStr <= h.endDate
      );

      // Separate college-wide holidays from class-specific leaves
      const collegeWideHoliday = matchingAll.find((h) => !h.type.startsWith('CLASS_LEAVE:'));
      const matchingClassLeaves = matchingAll
        .filter((h) => h.type.startsWith('CLASS_LEAVE:'))
        .map((h) => {
          const targetClassId = h.type.split(':')[1];
          return {
            id: h.id,
            title: h.title,
            classId: targetClassId,
            className: classNameMap.get(targetClassId) || 'Class',
          };
        });

      const activeClassLeave = classId
        ? matchingClassLeaves.find((cl) => cl.classId === String(classId))
        : null;

      if (collegeWideHoliday) {
        if (collegeWideHoliday.type === 'HOSTEL_LEAVE') hostelLeaveCount++;
        else holidayCount++;
      }

      const sessionsCount = sessionsByDate.get(fullDateStr) || 0;

      const isHolidayForScope = Boolean(collegeWideHoliday) || Boolean(activeClassLeave) || isWeeklyOff;

      calendarDays.push({
        dayNumber: dayNum,
        dateString: fullDateStr,
        weekdayName: dateObj.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' }),
        weekdayIndex: dateObj.getUTCDay(),
        isSunday: isWeeklyOff,
        isWeeklyOff,
        isHoliday: isHolidayForScope,
        holidayTitle: collegeWideHoliday
          ? collegeWideHoliday.title
          : activeClassLeave
          ? `Class ${activeClassLeave.className} Leave: ${activeClassLeave.title}`
          : isWeeklyOff
          ? weeklyOffLabel
          : null,
        holidayType: collegeWideHoliday
          ? collegeWideHoliday.type
          : activeClassLeave
          ? 'CLASS_LEAVE'
          : isWeeklyOff
          ? 'WEEKLY_OFF'
          : 'WORKING_DAY',
        classLeaves: matchingClassLeaves,
        sessionsCount,
      });
    }

    res.json({
      monthId: month.id,
      monthName: month.monthName,
      year: month.year,
      academicYearName: month.academicYear.name,
      weeklyOffDay: weeklyOffDayName,
      workingDays: netWorkingDays,
      totalDaysInMonth,
      firstDayWeekday,
      sundayCount,
      hostelLeaveCount,
      holidayCount,
      calendarDays,
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message || 'Failed to fetch calendar grid' });
  }
};

import { Response } from 'express';
import { prisma } from '../utils/prisma';
import { AuthRequest } from '../middleware/auth';
import { calculateNetWorkingDaysForMonth } from './holidayController';

// Helper function to extract month date range (e.g., July 2026 -> 2026-07-01 to 2026-07-31)
function getMonthDateBounds(monthName: string, year: number) {
  const monthMap: Record<string, number> = {
    january: 0, february: 1, march: 2, april: 3, may: 4, june: 5,
    july: 6, august: 7, september: 8, october: 9, november: 10, december: 11,
  };
  const monthIdx = monthMap[monthName.toLowerCase()] ?? 6;
  const startDate = new Date(Date.UTC(year, monthIdx, 1));
  const endDate = new Date(Date.UTC(year, monthIdx + 1, 0, 23, 59, 59));

  const startStr = startDate.toISOString().split('T')[0];
  const endStr = endDate.toISOString().split('T')[0];
  return { startStr, endStr, startDate, endDate };
}

// 1. Core Excel-Like Report Generator (Batched — ~6 queries total instead of 700+ N+1 queries)
export const getMonthlyAttendanceReport = async (req: AuthRequest, res: Response) => {
  try {
    const { classId, monthId } = req.query;

    if (!classId || !monthId) {
      return res.status(400).json({ error: 'Class and Academic Month are required' });
    }

    // Fetch Class, Academic Month & Settings in parallel
    const [cls, month, settings] = await Promise.all([
      prisma.class.findUnique({
        where: { id: String(classId) },
        include: { academicYear: true },
      }),
      prisma.academicMonth.findUnique({
        where: { id: String(monthId) },
        include: { academicYear: true },
      }),
      prisma.systemSettings.findFirst(),
    ]);

    if (!cls || !month) {
      return res.status(404).json({ error: 'Class or Academic Month not found' });
    }

    const threshold = settings?.attendanceThreshold || 75.0;
    const { startStr, endStr } = getMonthDateBounds(month.monthName, month.year);

    // Fetch EVERYTHING needed for the report in ONE parallel batch
    const [
      totalWorkingDays,
      students,
      classSubjects,
      sessions,
      attendanceRecords,
      dailyRecords,
      teacherAbsences,
    ] = await Promise.all([
      calculateNetWorkingDaysForMonth(month.id, cls.id),
      prisma.student.findMany({
        where: { classId: cls.id, active: true },
        orderBy: { rollNumber: 'asc' },
      }),
      prisma.classSubject.findMany({
        where: { classId: cls.id, active: true },
        include: {
          subject: true,
          teacher: true,
          subjectMonthlyConfigs: {
            where: { monthId: month.id },
          },
        },
        orderBy: { subject: { name: 'asc' } },
      }),
      prisma.attendanceSession.findMany({
        where: {
          classId: cls.id,
          date: { gte: startStr, lte: endStr },
        },
        select: { id: true, classSubjectId: true },
      }),
      prisma.attendanceRecord.findMany({
        where: {
          session: {
            classId: cls.id,
            date: { gte: startStr, lte: endStr },
          },
        },
        select: {
          studentId: true,
          status: true,
          session: { select: { classSubjectId: true } },
        },
      }),
      prisma.dailyAttendance.findMany({
        where: {
          classId: cls.id,
          date: { gte: startStr, lte: endStr },
        },
        select: { studentId: true, status: true, date: true },
      }),
      // Full-day teacher absences only (partial single-period absences do NOT deduct a full working day)
      prisma.teacherAttendance.findMany({
        where: {
          date: { gte: startStr, lte: endStr },
          period: null,
          OR: [{ classId: cls.id }, { classId: null }],
        },
        select: { date: true },
      }),
    ]);

    // Count taken sessions per classSubjectId in memory
    const takenByCS = new Map<string, number>();
    for (const s of sessions) {
      takenByCS.set(s.classSubjectId, (takenByCS.get(s.classSubjectId) || 0) + 1);
    }

    const subjectSummaries = classSubjects.map((cs, index) => {
      const config = cs.subjectMonthlyConfigs[0];
      const available = config ? config.availableClasses : totalWorkingDays;
      const takenCount = takenByCS.get(cs.id) || 0;
      const notTaken = Math.max(0, available - takenCount);

      return {
        slNo: index + 1,
        classSubjectId: cs.id,
        subjectId: cs.subject.id,
        subjectName: cs.subject.name,
        arabicName: cs.subject.arabicName || cs.subject.name,
        teacherName: cs.teacher.name,
        availableClasses: available,
        takenClasses: takenCount,
        notTakenClasses: notTaken,
      };
    });

    const grandTotalTaken = subjectSummaries.reduce((sum, s) => sum + s.takenClasses, 0);

    // Aggregate AttendanceRecords in memory: studentId -> classSubjectId -> { present, leave }
    const periodCounts = new Map<string, Map<string, { present: number; leave: number }>>();
    for (const rec of attendanceRecords) {
      const csId = rec.session.classSubjectId;
      let stuMap = periodCounts.get(rec.studentId);
      if (!stuMap) {
        stuMap = new Map();
        periodCounts.set(rec.studentId, stuMap);
      }
      let bucket = stuMap.get(csId);
      if (!bucket) {
        bucket = { present: 0, leave: 0 };
        stuMap.set(csId, bucket);
      }
      if (rec.status === 'PRESENT') bucket.present += 1;
      else if (rec.status === 'LEAVE') bucket.leave += 1;
    }

    // Aggregate DailyAttendance in memory: studentId -> { presentDays, leaveDates[] }
    const dailyByStudent = new Map<string, { presentDays: number; leaveDates: string[] }>();
    for (const d of dailyRecords) {
      let bucket = dailyByStudent.get(d.studentId);
      if (!bucket) {
        bucket = { presentDays: 0, leaveDates: [] };
        dailyByStudent.set(d.studentId, bucket);
      }
      if (d.status === 'PRESENT') bucket.presentDays += 1;
      else if (d.status === 'LEAVE') bucket.leaveDates.push(d.date);
    }

    const teacherAbsenceDateSet = new Set(teacherAbsences.map((t) => t.date));
    const distinctTeacherAbsenceDates = teacherAbsenceDateSet.size;

    // Build Student Row Matrix completely in memory (0 extra SQL queries!)
    const studentRows = students.map((student, sIdx) => {
      const stuPeriodMap = periodCounts.get(student.id);
      let grandTotalAttended = 0;
      let totalStudentSubjectLeaves = 0;

      const subjectStats = subjectSummaries.map((subj) => {
        const bucket = stuPeriodMap?.get(subj.classSubjectId);
        const attendedCount = bucket?.present || 0;
        const leaveCount = bucket?.leave || 0;

        grandTotalAttended += attendedCount;
        totalStudentSubjectLeaves += leaveCount;

        const netTaken = Math.max(0, subj.takenClasses - leaveCount);
        const percentage = netTaken > 0
          ? Math.min(100, Number(((attendedCount / netTaken) * 100).toFixed(2)))
          : 0;

        return {
          classSubjectId: subj.classSubjectId,
          subjectName: subj.subjectName,
          attended: attendedCount,
          taken: subj.takenClasses,
          leaveCount,
          netTaken,
          percentage,
        };
      });

      const sessionWiseNetTaken = Math.max(0, grandTotalTaken - totalStudentSubjectLeaves);
      const sessionWisePercentage = sessionWiseNetTaken > 0
        ? Math.min(100, Number(((grandTotalAttended / sessionWiseNetTaken) * 100).toFixed(2)))
        : 0;

      const stuDaily = dailyByStudent.get(student.id);
      const presentDaysCount = stuDaily?.presentDays || 0;
      const leaveDates = stuDaily?.leaveDates || [];
      const studentDailyLeaveCount = leaveDates.length;
      const extraStudentLeaveDates = leaveDates.filter((d) => !teacherAbsenceDateSet.has(d)).length;

      const dayWiseNetWorkingDays = Math.max(
        0,
        totalWorkingDays - distinctTeacherAbsenceDates - extraStudentLeaveDates
      );
      const monthlyLeave = Math.max(0, dayWiseNetWorkingDays - presentDaysCount);
      const dayWisePercentage = dayWiseNetWorkingDays > 0
        ? Math.min(100, Number(((presentDaysCount / dayWiseNetWorkingDays) * 100).toFixed(2)))
        : 0;

      const isAtRisk =
        (sessionWiseNetTaken > 0 && sessionWisePercentage < threshold) ||
        (dayWiseNetWorkingDays > 0 && dayWisePercentage < threshold);

      return {
        slNo: sIdx + 1,
        studentId: student.id,
        registerNumber: student.registerNumber,
        rollNumber: student.rollNumber,
        studentName: student.name,
        parentPhone: student.parentPhone || student.phone || '',
        subjectStats,
        grandTotalAttended,
        grandTotalTaken,
        sessionWiseAttended: grandTotalAttended,
        sessionWiseTaken: grandTotalTaken,
        sessionWiseLeave: totalStudentSubjectLeaves,
        sessionWiseNetTaken,
        sessionWisePercentage,
        overallPercentage: sessionWisePercentage,
        workingDays: totalWorkingDays,
        netWorkingDays: dayWiseNetWorkingDays,
        presentDays: presentDaysCount,
        studentDailyLeave: studentDailyLeaveCount,
        teacherAbsenceDays: distinctTeacherAbsenceDates,
        monthlyLeave,
        dayWiseWorkingDays: totalWorkingDays,
        dayWisePresentDays: presentDaysCount,
        dayWiseLeaveDays: studentDailyLeaveCount,
        dayWiseNetWorkingDays,
        dayWisePercentage,
        isAtRisk,
      };
    });

    const totalSessionPct = studentRows.reduce((sum, s) => sum + s.sessionWisePercentage, 0);
    const totalDayWisePct = studentRows.reduce((sum, s) => sum + s.dayWisePercentage, 0);
    const avgSessionPercentage = studentRows.length > 0 ? Number((totalSessionPct / studentRows.length).toFixed(2)) : 0;
    const avgDayWisePercentage = studentRows.length > 0 ? Number((totalDayWisePct / studentRows.length).toFixed(2)) : 0;

    res.json({
      className: cls.name,
      academicYearName: cls.academicYear.name,
      monthName: month.monthName,
      year: month.year,
      workingDays: totalWorkingDays,
      threshold,
      avgSessionPercentage,
      avgDayWisePercentage,
      subjectSummaries,
      students: studentRows,
    });
  } catch (error: any) {
    console.error('Report calculation error:', error);
    res.status(500).json({ error: error.message || 'Failed to generate monthly attendance report' });
  }
};

// 2. Admin Dashboard Overview Stats & Charts (Batched — zero N+1 loops!)
export const getDashboardStats = async (req: AuthRequest, res: Response) => {
  try {
    const { monthId } = req.query;

    const [totalStudents, totalClasses, totalSubjects, totalTeachers, settings, recentSessions, allMonths, activeClasses] =
      await Promise.all([
        prisma.student.count({ where: { active: true } }),
        prisma.class.count({ where: { active: true } }),
        prisma.subject.count({ where: { active: true } }),
        prisma.teacher.count({ where: { active: true } }),
        prisma.systemSettings.findFirst(),
        prisma.attendanceSession.findMany({
          take: 6,
          orderBy: { createdAt: 'desc' },
          include: {
            class: true,
            classSubject: {
              include: { subject: true, teacher: true },
            },
          },
        }),
        prisma.academicMonth.findMany({ include: { academicYear: true } }),
        prisma.class.findMany({ where: { active: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
      ]);

    const cleanMonthId = String(monthId || '').trim();
    let activeMonth =
      cleanMonthId && cleanMonthId !== 'undefined' && cleanMonthId !== 'null'
        ? allMonths.find((m) => m.id === cleanMonthId) || null
        : null;

    if (!activeMonth) {
      const now = new Date();
      const currentMonthName = now.toLocaleString('default', { month: 'long' }).toLowerCase();
      const currentYear = now.getFullYear();
      activeMonth =
        allMonths.find((m) => m.year === currentYear && m.monthName.toLowerCase() === currentMonthName) ||
        allMonths[0] ||
        null;
    }

    const threshold = settings?.attendanceThreshold || 75.0;

    let classChartData: any[] = [];
    if (activeMonth) {
      const { startStr, endStr } = getMonthDateBounds(activeMonth.monthName, activeMonth.year);

      // Single batch fetch for all classes in the active month
      const [monthSessions, monthRecords] = await Promise.all([
        prisma.attendanceSession.findMany({
          where: { date: { gte: startStr, lte: endStr } },
          select: { classId: true },
        }),
        prisma.attendanceRecord.findMany({
          where: {
            status: { not: 'LEAVE' },
            session: { date: { gte: startStr, lte: endStr } },
          },
          select: { status: true, session: { select: { classId: true } } },
        }),
      ]);

      const sessionsByClass = new Map<string, number>();
      for (const s of monthSessions) {
        sessionsByClass.set(s.classId, (sessionsByClass.get(s.classId) || 0) + 1);
      }

      const recordsByClass = new Map<string, { total: number; present: number }>();
      for (const r of monthRecords) {
        const cid = r.session.classId;
        let bucket = recordsByClass.get(cid);
        if (!bucket) {
          bucket = { total: 0, present: 0 };
          recordsByClass.set(cid, bucket);
        }
        bucket.total += 1;
        if (r.status === 'PRESENT') bucket.present += 1;
      }

      classChartData = activeClasses.map((c) => {
        const bucket = recordsByClass.get(c.id);
        const total = bucket?.total || 0;
        const present = bucket?.present || 0;
        const percentage = total > 0 ? Number(((present / total) * 100).toFixed(1)) : 0;
        return {
          className: c.name,
          percentage,
          totalSessions: sessionsByClass.get(c.id) || 0,
        };
      });
    }

    res.json({
      totalStudents,
      totalClasses,
      totalSubjects,
      totalTeachers,
      threshold,
      lastBackupAt: settings?.lastBackupAt ? settings.lastBackupAt.toISOString() : null,
      activeMonthName: activeMonth ? `${activeMonth.monthName} ${activeMonth.year}` : 'N/A',
      recentSessions,
      classChartData,
    });
  } catch (error: any) {
    console.error('Error fetching dashboard stats:', error);
    res.status(500).json({ error: error.message || 'Failed to fetch dashboard statistics' });
  }
};

// 3. Students At Risk (Batched — 3 queries total instead of 300+ sequential queries!)
export const getStudentsAtRisk = async (req: AuthRequest, res: Response) => {
  try {
    const { monthId } = req.query;
    const cleanMonthId = String(monthId || '').trim();

    const [allMonths, settings] = await Promise.all([
      prisma.academicMonth.findMany(),
      prisma.systemSettings.findFirst(),
    ]);

    let month =
      cleanMonthId && cleanMonthId !== 'undefined' && cleanMonthId !== 'null'
        ? allMonths.find((m) => m.id === cleanMonthId) || null
        : null;

    if (!month) {
      const now = new Date();
      const currentMonthName = now.toLocaleString('default', { month: 'long' }).toLowerCase();
      const currentYear = now.getFullYear();
      month =
        allMonths.find((m) => m.year === currentYear && m.monthName.toLowerCase() === currentMonthName) ||
        allMonths[0] ||
        null;
    }

    if (!month) {
      return res.json([]);
    }

    const threshold = settings?.attendanceThreshold || 75.0;
    const { startStr, endStr } = getMonthDateBounds(month.monthName, month.year);

    const [students, monthRecords] = await Promise.all([
      prisma.student.findMany({
        where: { active: true },
        include: { class: true },
      }),
      prisma.attendanceRecord.findMany({
        where: { session: { date: { gte: startStr, lte: endStr } } },
        select: { studentId: true, status: true },
      }),
    ]);

    const statsByStudent = new Map<string, { present: number; leave: number; nonLeaveTotal: number }>();
    for (const r of monthRecords) {
      let bucket = statsByStudent.get(r.studentId);
      if (!bucket) {
        bucket = { present: 0, leave: 0, nonLeaveTotal: 0 };
        statsByStudent.set(r.studentId, bucket);
      }
      if (r.status === 'LEAVE') {
        bucket.leave += 1;
      } else {
        bucket.nonLeaveTotal += 1;
        if (r.status === 'PRESENT') bucket.present += 1;
      }
    }

    const atRiskList: any[] = [];
    for (const student of students) {
      const bucket = statsByStudent.get(student.id);
      if (!bucket || bucket.nonLeaveTotal === 0) continue;

      const percentage = Math.min(100, Number(((bucket.present / bucket.nonLeaveTotal) * 100).toFixed(2)));
      if (percentage < threshold) {
        atRiskList.push({
          studentId: student.id,
          name: student.name,
          registerNumber: student.registerNumber,
          rollNumber: student.rollNumber,
          className: student.class.name,
          totalRecords: bucket.nonLeaveTotal,
          presentRecords: bucket.present,
          leaveRecords: bucket.leave,
          percentage,
          threshold,
        });
      }
    }

    res.json(atRiskList);
  } catch (error: any) {
    res.status(500).json({ error: 'Failed to fetch students at risk' });
  }
};

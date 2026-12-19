import { Request, Response } from 'express';
import { prisma } from '../utils/prisma';
import { ensureAdminSeeded, cleanResetDatabase } from '../seed';
import { calculateNetWorkingDaysForMonth } from './holidayController';
import { getCurrentYearMonth, getTodayDateString } from '../utils/date';

const monthNamesArray = [
  'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december',
];

export const cleanResetSystem = async (_req: Request, res: Response) => {
  try {
    await cleanResetDatabase();
    res.json({
      message: 'System database successfully wiped clean! Ready for official college roster.',
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message || 'Failed to perform clean reset' });
  }
};

export const seedSystem = async (_req: Request, res: Response) => {
  try {
    await ensureAdminSeeded();
    res.json({
      message: 'System database successfully initialized!',
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message || 'Failed to seed system' });
  }
};

export const getPublicStudentAttendance = async (req: Request, res: Response) => {
  try {
    const { registerNumber, search, monthId } = req.query;
    const queryTerm = String(registerNumber || search || '').trim();

    if (!queryTerm) {
      return res.status(400).json({ error: 'Please enter your exact Register Number' });
    }

    // 1. Exact Register Number match only (prevents student data enumeration via partial name search)
    const student = await prisma.student.findFirst({
      where: {
        registerNumber: { equals: queryTerm },
        active: true,
      },
      include: {
        class: {
          include: {
            academicYear: true,
          },
        },
      },
    });

    if (!student) {
      return res.status(404).json({ error: `No active student found with Register Number "${queryTerm}". Please enter your exact Register Number.` });
    }

    // 2. Resolve Academic Month (selected monthId or current active month matching today)
    let month = null;
    if (monthId) {
      month = await prisma.academicMonth.findUnique({ where: { id: String(monthId) } });
    }

    if (!month) {
      const settingsForTz = await prisma.systemSettings.findFirst({ select: { timezone: true } });
      const { year: currentYear, monthName: currentMonthName } = getCurrentYearMonth(settingsForTz?.timezone);

      month = await prisma.academicMonth.findFirst({
        where: {
          year: currentYear,
          monthName: { equals: currentMonthName },
        },
      });

      if (!month) {
        month = await prisma.academicMonth.findFirst({ orderBy: [{ year: 'desc' }] });
      }
    }

    if (!month) {
      return res.status(404).json({ error: 'No active academic month found' });
    }

    // Date range bounds for month
    const monthMap: Record<string, number> = {
      january: 0, february: 1, march: 2, april: 3, may: 4, june: 5,
      july: 6, august: 7, september: 8, october: 9, november: 10, december: 11,
    };
    const monthIdx = monthMap[month.monthName.toLowerCase()] ?? 6;
    const startDate = new Date(Date.UTC(month.year, monthIdx, 1));
    const endDate = new Date(Date.UTC(month.year, monthIdx + 1, 0, 23, 59, 59));
    const startStr = startDate.toISOString().split('T')[0];
    const endStr = endDate.toISOString().split('T')[0];

    // 3. Fetch Class Subjects assigned to student's class
    const classSubjects = await prisma.classSubject.findMany({
      where: { classId: student.classId, active: true },
      include: {
        subject: true,
        teacher: true,
        subjectMonthlyConfigs: { where: { monthId: month.id } },
      },
      orderBy: { subject: { name: 'asc' } },
    });

    // 4. Calculate Subject Breakdown for Student in ONE parallel batch
    const [totalWorkingDays, monthSessions, studentRecords] = await Promise.all([
      calculateNetWorkingDaysForMonth(month.id, student.classId),
      prisma.attendanceSession.findMany({
        where: { classId: student.classId, date: { gte: startStr, lte: endStr } },
        select: { classSubjectId: true },
      }),
      prisma.attendanceRecord.findMany({
        where: {
          studentId: student.id,
          session: { date: { gte: startStr, lte: endStr } },
        },
        select: { status: true, session: { select: { classSubjectId: true } } },
      }),
    ]);

    const takenByCS = new Map<string, number>();
    for (const s of monthSessions) {
      takenByCS.set(s.classSubjectId, (takenByCS.get(s.classSubjectId) || 0) + 1);
    }
    const studentByCS = new Map<string, { present: number; leave: number }>();
    for (const r of studentRecords) {
      const csId = r.session.classSubjectId;
      let b = studentByCS.get(csId);
      if (!b) {
        b = { present: 0, leave: 0 };
        studentByCS.set(csId, b);
      }
      if (r.status === 'PRESENT') b.present += 1;
      else if (r.status === 'LEAVE') b.leave += 1;
    }

    let grandTotalAttended = 0;
    let grandTotalTaken = 0;
    let totalStudentSubjectLeaves = 0;

    const subjectBreakdown = classSubjects.map((cs) => {
      const config = cs.subjectMonthlyConfigs[0];
      const available = config ? config.availableClasses : totalWorkingDays;
      const takenCount = takenByCS.get(cs.id) || 0;
      const b = studentByCS.get(cs.id);
      const attendedCount = b?.present || 0;
      const leaveCount = b?.leave || 0;

      grandTotalAttended += attendedCount;
      grandTotalTaken += takenCount;
      totalStudentSubjectLeaves += leaveCount;

      const netTaken = Math.max(0, takenCount - leaveCount);
      const percentage = netTaken > 0 ? Math.min(100, Number(((attendedCount / netTaken) * 100).toFixed(2))) : 0;

      return {
        subjectName: cs.subject.name,
        arabicName: cs.subject.arabicName || cs.subject.name,
        teacherName: cs.teacher.name,
        availableClasses: available,
        takenClasses: takenCount,
        leaveCount,
        netTaken,
        notTakenClasses: Math.max(0, available - takenCount),
        attendedCount,
        percentage,
      };
    });

    // 5. Day-wise Attendance & Official Leave Deductions (only full-day teacher absences deduct a full day)
    const [teacherAbsences, presentDaysCount, studentDailyLeaveRecords] = await Promise.all([
      prisma.teacherAttendance.findMany({
        where: {
          date: { gte: startStr, lte: endStr },
          period: null,
          OR: [{ classId: student.classId }, { classId: null }],
        },
        select: { date: true },
      }),
      prisma.dailyAttendance.count({
        where: {
          studentId: student.id,
          classId: student.classId,
          status: 'PRESENT',
          date: { gte: startStr, lte: endStr },
        },
      }),
      prisma.dailyAttendance.findMany({
        where: {
          studentId: student.id,
          classId: student.classId,
          status: 'LEAVE',
          date: { gte: startStr, lte: endStr },
        },
        select: { date: true },
      }),
    ]);

    const teacherAbsenceDateSet = new Set(teacherAbsences.map((t) => t.date));
    const distinctTeacherAbsenceDates = teacherAbsenceDateSet.size;
    const studentDailyLeave = studentDailyLeaveRecords.length;
    const extraStudentLeaveDates = studentDailyLeaveRecords.filter(
      (r) => !teacherAbsenceDateSet.has(r.date)
    ).length;

    const netWorkingDays = Math.max(0, totalWorkingDays - distinctTeacherAbsenceDates - extraStudentLeaveDates);
    const monthlyLeave = Math.max(0, netWorkingDays - presentDaysCount);
    const dayWisePercentage = netWorkingDays > 0
      ? Math.min(100, Number(((presentDaysCount / netWorkingDays) * 100).toFixed(2)))
      : 0;
    const netGrandTotalTaken = Math.max(0, grandTotalTaken - totalStudentSubjectLeaves);
    const overallPercentage = netGrandTotalTaken > 0
      ? Math.min(100, Number(((grandTotalAttended / netGrandTotalTaken) * 100).toFixed(2)))
      : 0;

    // 6. Recent Session Records Logs
    const sessionLogs = await prisma.attendanceRecord.findMany({
      where: {
        studentId: student.id,
        session: { date: { gte: startStr, lte: endStr } },
      },
      include: {
        session: {
          include: {
            classSubject: {
              include: { subject: true, teacher: true },
            },
          },
        },
      },
      orderBy: { session: { date: 'desc' } },
      take: 20,
    });

    const settings = await prisma.systemSettings.findFirst();

    res.json({
      student: {
        id: student.id,
        name: student.name,
        registerNumber: student.registerNumber,
        rollNumber: student.rollNumber,
        className: student.class.name,
        admissionNo: student.admissionNo,
      },
      monthName: month.monthName,
      year: month.year,
      workingDays: totalWorkingDays,
      netWorkingDays,
      studentDailyLeave,
      threshold: settings?.attendanceThreshold || 75.0,
      grandTotalAttended,
      grandTotalTaken,
      totalStudentSubjectLeaves,
      netGrandTotalTaken,
      overallPercentage,
      presentDaysCount,
      monthlyLeave,
      dayWisePercentage,
      subjectBreakdown,
      sessionLogs,
    });
  } catch (error: any) {
    console.error('Public student search error:', error);
    res.status(500).json({ error: error.message || 'Failed to search student attendance' });
  }
};

export const getPublicStudentCertificate = async (req: Request, res: Response) => {
  try {
    const { registerNumber, monthId } = req.query;
    const regNo = String(registerNumber || '').trim();

    if (!regNo) {
      return res.status(400).json({ error: 'Exact Register Number is required' });
    }

    const student = await prisma.student.findFirst({
      where: { registerNumber: { equals: regNo }, active: true },
      include: { class: { include: { academicYear: true } } },
    });

    if (!student) {
      return res.status(404).json({ error: 'Student not found' });
    }

    const month = monthId
      ? await prisma.academicMonth.findUnique({ where: { id: String(monthId) } })
      : await prisma.academicMonth.findFirst({ orderBy: [{ year: 'desc' }, { id: 'desc' }] });

    if (!month) {
      return res.status(404).json({ error: 'Academic month not found' });
    }

    const monthMap: Record<string, number> = {
      january: 0, february: 1, march: 2, april: 3, may: 4, june: 5,
      july: 6, august: 7, september: 8, october: 9, november: 10, december: 11,
    };
    const monthIdx = monthMap[month.monthName.toLowerCase()] ?? 6;
    const startStr = new Date(Date.UTC(month.year, monthIdx, 1)).toISOString().split('T')[0];
    const endStr = new Date(Date.UTC(month.year, monthIdx + 1, 0, 23, 59, 59)).toISOString().split('T')[0];

    const classSubjects = await prisma.classSubject.findMany({
      where: { classId: student.classId, active: true },
      include: { subject: true, teacher: true },
    });

    const workingDays = await calculateNetWorkingDaysForMonth(month.id, student.classId);

    let totalAttended = 0;
    let totalTaken = 0;
    let totalLeaves = 0;

    const subjectBreakdown = await Promise.all(
      classSubjects.map(async (cs) => {
        const [taken, attended, leaveCount] = await Promise.all([
          prisma.attendanceSession.count({
            where: { classSubjectId: cs.id, date: { gte: startStr, lte: endStr } },
          }),
          prisma.attendanceRecord.count({
            where: {
              studentId: student.id,
              status: 'PRESENT',
              session: { classSubjectId: cs.id, date: { gte: startStr, lte: endStr } },
            },
          }),
          prisma.attendanceRecord.count({
            where: {
              studentId: student.id,
              status: 'LEAVE',
              session: { classSubjectId: cs.id, date: { gte: startStr, lte: endStr } },
            },
          }),
        ]);

        const netTaken = Math.max(0, taken - leaveCount);
        totalAttended += attended;
        totalTaken += taken;
        totalLeaves += leaveCount;

        return {
          subjectName: cs.subject.name,
          arabicName: cs.subject.arabicName,
          teacherName: cs.teacher.name,
          attended,
          taken,
          leaveCount,
          netTaken,
          percentage: netTaken > 0 ? Math.min(100, Number(((attended / netTaken) * 100).toFixed(2))) : 0,
        };
      })
    );

    const netTotalTaken = Math.max(0, totalTaken - totalLeaves);
    const overallPercentage = netTotalTaken > 0 ? Math.min(100, Number(((totalAttended / netTotalTaken) * 100).toFixed(2))) : 0;
    const settings = await prisma.systemSettings.findFirst();

    res.json({
      certificateNo: `SHC-NOC-${student.registerNumber}-${month.year}`,
      issueDate: getTodayDateString(settings?.timezone),
      collegeName: settings?.collegeName || 'Sirajul Huda College of Science and Integrated Studies, Nadapuram',
      university: 'Jamiathul Hind Al Islamiya',
      student: {
        id: student.id,
        name: student.name,
        registerNumber: student.registerNumber,
        rollNumber: student.rollNumber,
        className: student.class.name,
        academicYearName: student.class.academicYear.name,
      },
      monthName: month.monthName,
      year: month.year,
      workingDays,
      totalAttended,
      totalTaken,
      totalLeaves,
      netTotalTaken,
      overallPercentage,
      isEligible: overallPercentage >= (settings?.attendanceThreshold || 75.0),
      subjectBreakdown,
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message || 'Failed to generate certificate' });
  }
};

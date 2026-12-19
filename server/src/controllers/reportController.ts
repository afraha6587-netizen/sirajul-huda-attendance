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

// 1. Core Excel-Like Report Generator
export const getMonthlyAttendanceReport = async (req: AuthRequest, res: Response) => {
  try {
    const { classId, monthId } = req.query;

    if (!classId || !monthId) {
      return res.status(400).json({ error: 'Class and Academic Month are required' });
    }

    // Fetch Class & Academic Month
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

    // Dynamic Net Working Days Calculation (accounts for general and class-specific leaves)
    const totalWorkingDays = await calculateNetWorkingDaysForMonth(month.id, cls.id);

    const threshold = settings?.attendanceThreshold || 75.0;
    const { startStr, endStr } = getMonthDateBounds(month.monthName, month.year);

    // Fetch active students in class
    const students = await prisma.student.findMany({
      where: { classId: cls.id, active: true },
      orderBy: { rollNumber: 'asc' },
    });

    // Fetch active class-subject assignments
    const classSubjects = await prisma.classSubject.findMany({
      where: { classId: cls.id, active: true },
      include: {
        subject: true,
        teacher: true,
        subjectMonthlyConfigs: {
          where: { monthId: month.id },
        },
      },
      orderBy: { subject: { name: 'asc' } },
    });

    // Compute Subject Summaries & Taken Classes
    const subjectSummaries = await Promise.all(
      classSubjects.map(async (cs, index) => {
        const config = cs.subjectMonthlyConfigs[0];
        const available = config ? config.availableClasses : totalWorkingDays;

        // Taken class count (count of distinct sessions conducted)
        const takenCount = await prisma.attendanceSession.count({
          where: {
            classSubjectId: cs.id,
            date: { gte: startStr, lte: endStr },
          },
        });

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
      })
    );

    const grandTotalTaken = subjectSummaries.reduce((sum, s) => sum + s.takenClasses, 0);

    // Fetch full-day Teacher Absences for this class & month (partial single-period absences do NOT deduct a full working day)
    const teacherAbsences = await prisma.teacherAttendance.findMany({
      where: {
        date: { gte: startStr, lte: endStr },
        period: null,
        OR: [{ classId: cls.id }, { classId: null }],
      },
    });

    const teacherAbsenceDateSet = new Set(teacherAbsences.map((t) => t.date));
    const distinctTeacherAbsenceDates = teacherAbsenceDateSet.size;

    // Build Student Row Matrix
    const studentRows = await Promise.all(
      students.map(async (student, sIdx) => {
        let grandTotalAttended = 0;
        let totalStudentSubjectLeaves = 0;

        // Subject Breakdown for Student
        const subjectStats = await Promise.all(
          subjectSummaries.map(async (subj) => {
            const [attendedCount, leaveCount] = await Promise.all([
              prisma.attendanceRecord.count({
                where: {
                  studentId: student.id,
                  status: 'PRESENT',
                  session: {
                    classSubjectId: subj.classSubjectId,
                    date: { gte: startStr, lte: endStr },
                  },
                },
              }),
              prisma.attendanceRecord.count({
                where: {
                  studentId: student.id,
                  status: 'LEAVE',
                  session: {
                    classSubjectId: subj.classSubjectId,
                    date: { gte: startStr, lte: endStr },
                  },
                },
              }),
            ]);

            grandTotalAttended += attendedCount;
            totalStudentSubjectLeaves += leaveCount;

            // Deduct this student's official/excused LEAVE sessions from taken classes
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
          })
        );

        // 1. SESSION-WISE (SUBJECT/PERIOD) ATTENDANCE TOTAL (Deducts this student's official leaves)
        const sessionWiseNetTaken = Math.max(0, grandTotalTaken - totalStudentSubjectLeaves);
        const sessionWisePercentage = sessionWiseNetTaken > 0
          ? Math.min(100, Number(((grandTotalAttended / sessionWiseNetTaken) * 100).toFixed(2)))
          : 0;

        // 2. DAY-WISE ATTENDANCE TOTAL (Deducts class holidays, teacher absence & this student's official leaves)
        const [presentDaysCount, studentDailyLeaveRecords] = await Promise.all([
          prisma.dailyAttendance.count({
            where: {
              studentId: student.id,
              classId: cls.id,
              status: 'PRESENT',
              date: { gte: startStr, lte: endStr },
            },
          }),
          prisma.dailyAttendance.findMany({
            where: {
              studentId: student.id,
              classId: cls.id,
              status: 'LEAVE',
              date: { gte: startStr, lte: endStr },
            },
            select: { date: true },
          }),
        ]);

        const studentDailyLeaveCount = studentDailyLeaveRecords.length;
        const extraStudentLeaveDates = studentDailyLeaveRecords.filter(
          (r) => !teacherAbsenceDateSet.has(r.date)
        ).length;

        // Net working days reduced by teacher absence, class holidays, and this student's official/excused leaves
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
          subjectStats,
          // Session-wise metrics (Period / Subject Total)
          grandTotalAttended,
          grandTotalTaken,
          sessionWiseAttended: grandTotalAttended,
          sessionWiseTaken: grandTotalTaken,
          sessionWiseLeave: totalStudentSubjectLeaves,
          sessionWiseNetTaken,
          sessionWisePercentage,
          overallPercentage: sessionWisePercentage, // Backward compatible alias

          // Day-wise metrics (Daily Roll-call Total)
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
      })
    );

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

// 2. Admin Dashboard Overview Stats & Charts
export const getDashboardStats = async (req: AuthRequest, res: Response) => {
  try {
    const { monthId } = req.query;

    const [totalStudents, totalClasses, totalSubjects, totalTeachers, settings] = await Promise.all([
      prisma.student.count({ where: { active: true } }),
      prisma.class.count({ where: { active: true } }),
      prisma.subject.count({ where: { active: true } }),
      prisma.teacher.count({ where: { active: true } }),
      prisma.systemSettings.findFirst(),
    ]);

    let activeMonth = null;
    const cleanMonthId = String(monthId || '').trim();

    if (cleanMonthId && cleanMonthId !== 'undefined' && cleanMonthId !== 'null') {
      activeMonth = await prisma.academicMonth.findUnique({
        where: { id: cleanMonthId },
        include: { academicYear: true },
      });
    }

    if (!activeMonth) {
      const now = new Date();
      const currentMonthName = now.toLocaleString('default', { month: 'long' }).toLowerCase();
      const currentYear = now.getFullYear();

      const allMonths = await prisma.academicMonth.findMany({ include: { academicYear: true } });
      activeMonth = allMonths.find(
        (m) => m.year === currentYear && m.monthName.toLowerCase() === currentMonthName
      ) || null;

      if (!activeMonth) {
        activeMonth = allMonths[0] || null;
      }
    }

    const threshold = settings?.attendanceThreshold || 75.0;

    // Recent Sessions
    const recentSessions = await prisma.attendanceSession.findMany({
      take: 6,
      orderBy: { createdAt: 'desc' },
      include: {
        class: true,
        classSubject: {
          include: { subject: true, teacher: true },
        },
      },
    });

    // Class-wise attendance summary for active month
    let classChartData: any[] = [];
    if (activeMonth) {
      const classes = await prisma.class.findMany({ where: { active: true } });
      const { startStr, endStr } = getMonthDateBounds(activeMonth.monthName, activeMonth.year);

      for (const c of classes) {
        const totalRecords = await prisma.attendanceRecord.count({
          where: {
            status: { not: 'LEAVE' },
            session: { classId: c.id, date: { gte: startStr, lte: endStr } },
          },
        });
        const presentRecords = await prisma.attendanceRecord.count({
          where: {
            status: 'PRESENT',
            session: { classId: c.id, date: { gte: startStr, lte: endStr } },
          },
        });
        const percentage = totalRecords > 0 ? Number(((presentRecords / totalRecords) * 100).toFixed(1)) : 0;
        classChartData.push({
          className: c.name,
          percentage,
          totalSessions: await prisma.attendanceSession.count({
            where: { classId: c.id, date: { gte: startStr, lte: endStr } },
          }),
        });
      }
    }

    res.json({
      totalStudents,
      totalClasses,
      totalSubjects,
      totalTeachers,
      threshold,
      activeMonthName: activeMonth ? `${activeMonth.monthName} ${activeMonth.year}` : 'N/A',
      recentSessions,
      classChartData,
    });
  } catch (error: any) {
    console.error('Error fetching dashboard stats:', error);
    res.status(500).json({ error: error.message || 'Failed to fetch dashboard statistics' });
  }
};

// 3. Students At Risk (Below Threshold)
export const getStudentsAtRisk = async (req: AuthRequest, res: Response) => {
  try {
    const { monthId } = req.query;

    let month = null;
    const cleanMonthId = String(monthId || '').trim();

    if (cleanMonthId && cleanMonthId !== 'undefined' && cleanMonthId !== 'null') {
      month = await prisma.academicMonth.findUnique({ where: { id: cleanMonthId } });
    }

    if (!month) {
      const now = new Date();
      const currentMonthName = now.toLocaleString('default', { month: 'long' }).toLowerCase();
      const currentYear = now.getFullYear();
      const allMonths = await prisma.academicMonth.findMany();
      month = allMonths.find(
        (m) => m.year === currentYear && m.monthName.toLowerCase() === currentMonthName
      ) || allMonths[0] || null;
    }

    if (!month) {
      return res.json([]);
    }

    const settings = await prisma.systemSettings.findFirst();
    const threshold = settings?.attendanceThreshold || 75.0;
    const { startStr, endStr } = getMonthDateBounds(month.monthName, month.year);

    const students = await prisma.student.findMany({
      where: { active: true },
      include: { class: true },
    });

    const atRiskList: any[] = [];

    for (const student of students) {
      const [totalRecords, leaveRecords, presentRecords] = await Promise.all([
        prisma.attendanceRecord.count({
          where: {
            studentId: student.id,
            status: { not: 'LEAVE' },
            session: { date: { gte: startStr, lte: endStr } },
          },
        }),
        prisma.attendanceRecord.count({
          where: {
            studentId: student.id,
            status: 'LEAVE',
            session: { date: { gte: startStr, lte: endStr } },
          },
        }),
        prisma.attendanceRecord.count({
          where: {
            studentId: student.id,
            status: 'PRESENT',
            session: { date: { gte: startStr, lte: endStr } },
          },
        }),
      ]);

      if (totalRecords === 0) continue;

      const percentage = Math.min(100, Number(((presentRecords / totalRecords) * 100).toFixed(2)));

      if (percentage < threshold) {
        atRiskList.push({
          studentId: student.id,
          name: student.name,
          registerNumber: student.registerNumber,
          rollNumber: student.rollNumber,
          className: student.class.name,
          totalRecords,
          presentRecords,
          leaveRecords,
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

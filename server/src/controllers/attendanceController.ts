import { Request, Response } from 'express';
import { prisma } from '../utils/prisma';

export const checkClassLeaveForDate = async (classId: string, dateStr: string) => {
  const holidays = await prisma.institutionHoliday.findMany({
    where: {
      startDate: { lte: dateStr },
      endDate: { gte: dateStr },
    },
  });

  const matchingLeave = holidays.find((h) => {
    if (h.type && h.type.startsWith('CLASS_LEAVE:')) {
      const targetClassId = h.type.split(':')[1];
      return targetClassId === classId;
    }
    return true; // College-wide holiday or leave
  });

  return matchingLeave || null;
};

export const checkClassLeaveEndpoint = async (req: Request, res: Response) => {
  try {
    const { classId, date } = req.query;
    if (!classId || !date) {
      return res.status(400).json({ error: 'classId and date are required' });
    }

    const leave = await checkClassLeaveForDate(String(classId), String(date).trim());
    if (leave) {
      const cls = await prisma.class.findUnique({ where: { id: String(classId) } });
      const isClassSpecific = leave.type && leave.type.startsWith('CLASS_LEAVE:');
      const message = isClassSpecific
        ? `This day (${date}) is declared as leave for Class ${cls?.name || ''} because of: "${leave.title}". Marking of attendance is not available.`
        : `This day (${date}) is declared as college-wide holiday/leave because of: "${leave.title}". Marking of attendance is not available.`;

      return res.json({
        isLeave: true,
        reason: leave.title,
        message,
        holiday: {
          id: leave.id,
          title: leave.title,
          type: leave.type,
          startDate: leave.startDate,
          endDate: leave.endDate,
        },
      });
    }

    res.json({ isLeave: false });
  } catch (error: any) {
    res.status(500).json({ error: error.message || 'Failed to check class leave status' });
  }
};

const VALID_STATUSES = new Set(['PRESENT', 'ABSENT', 'LEAVE']);

function formatWhatsAppPhone(rawPhone: string): string {
  const cleanPhone = rawPhone.replace(/[^0-9]/g, '');
  if (!cleanPhone) return '';
  return cleanPhone.length === 10 ? `91${cleanPhone}` : cleanPhone;
}

export const saveAttendanceSession = async (req: Request, res: Response) => {
  try {
    const { classSubjectId, date, period, records, topicTaught, kitabPage, isEdit, sessionId } = req.body;
    const reqUser = (req as any).user;
    const userId = reqUser.id;

    if (!classSubjectId || !date || !records || !Array.isArray(records)) {
      return res.status(400).json({ error: 'classSubjectId, date, and student records array are required' });
    }

    const cs = await prisma.classSubject.findUnique({
      where: { id: classSubjectId },
      include: { subject: true, class: true, teacher: true },
    });

    if (!cs) {
      return res.status(404).json({ error: 'Class Subject assignment not found' });
    }

    // Enforce teacher assignment ownership (Admins can mark any class/subject)
    if (reqUser.role !== 'ADMIN') {
      const teacherProfile = await prisma.teacher.findFirst({ where: { userId } });
      if (!teacherProfile || cs.teacherId !== teacherProfile.id) {
        return res.status(403).json({
          error: 'Permission denied. You can only mark attendance for subjects assigned to you.',
        });
      }
    }

    // Validate all student status values & deduplicate by studentId
    const dedupedRecordsMap = new Map<string, 'PRESENT' | 'ABSENT' | 'LEAVE'>();
    for (const r of records) {
      if (!r?.studentId || !VALID_STATUSES.has(r.status)) {
        return res.status(400).json({ error: 'Each attendance record must have a valid studentId and status (PRESENT, ABSENT, or LEAVE).' });
      }
      dedupedRecordsMap.set(String(r.studentId), r.status);
    }
    const cleanRecords = Array.from(dedupedRecordsMap.entries()).map(([studentId, status]) => ({
      studentId,
      status,
    }));

    const dateStr = String(date).trim();

    // Check if this date is declared as leave / holiday for this class
    const declaredLeave = await checkClassLeaveForDate(cs.classId, dateStr);
    if (declaredLeave) {
      const isClassSpecific = declaredLeave.type && declaredLeave.type.startsWith('CLASS_LEAVE:');
      const msg = isClassSpecific
        ? `Attendance cannot be marked: This day (${dateStr}) is declared as leave for Class ${cs.class.name} because of: "${declaredLeave.title}".`
        : `Attendance cannot be marked: This day (${dateStr}) is declared as college-wide holiday/leave because of: "${declaredLeave.title}".`;
      return res.status(409).json({
        error: msg,
        isDeclaredLeave: true,
        leaveReason: declaredLeave.title,
      });
    }

    // Check if session already exists for this subject on this date (prevents duplicate attendance on same day)
    let existingSession = await prisma.attendanceSession.findFirst({
      where: {
        classSubjectId,
        date: dateStr,
      },
      include: {
        classSubject: {
          include: {
            subject: true,
            teacher: true,
          },
        },
      },
    });

    // If attendance is already marked and this is NOT an explicit edit: reject second marking attempt
    if (existingSession && !isEdit && sessionId !== existingSession.id) {
      const subjectName = cs.subject.name || 'this subject';
      const teacherName = cs.teacher.name || 'Usthad';
      return res.status(409).json({
        error: `Attendance is already marked for ${subjectName} on ${dateStr} (Period ${existingSession.period} by ${teacherName}). A second attendance cannot be created for the same subject on the same day. Please use the Edit Attendance option to update the existing record.`,
        alreadyMarked: true,
        existingSession: {
          id: existingSession.id,
          period: existingSession.period,
          topicTaught: existingSession.topicTaught,
          kitabPage: existingSession.kitabPage,
          date: existingSession.date,
        },
      });
    }

    let session;
    let isUpdated = false;

    if (existingSession) {
      // Update existing session topic and records in place (No duplicate session created)
      session = await prisma.attendanceSession.update({
        where: { id: existingSession.id },
        data: {
          period: Number(period || existingSession.period || 1),
          topicTaught: topicTaught !== undefined ? topicTaught : existingSession.topicTaught,
          kitabPage: kitabPage !== undefined ? kitabPage : existingSession.kitabPage,
        },
      });

      // Delete old records and re-create with updated statuses
      await prisma.attendanceRecord.deleteMany({
        where: { sessionId: session.id },
      });
      isUpdated = true;
    } else {
      session = await prisma.attendanceSession.create({
        data: {
          classId: cs.classId,
          subjectId: cs.subjectId,
          classSubjectId: cs.id,
          teacherId: cs.teacherId,
          date: dateStr,
          period: Number(period || 1),
          topicTaught: topicTaught || null,
          kitabPage: kitabPage || null,
          createdById: userId,
        },
      });
    }

    // Insert deduplicated attendance records
    await prisma.attendanceRecord.createMany({
      data: cleanRecords.map((r) => ({
        sessionId: session!.id,
        studentId: r.studentId,
        status: r.status, // "PRESENT", "ABSENT", "LEAVE"
      })),
    });

    // Smart Daily Attendance sync (batched — 2 read queries + parallel writes instead of 80+ sequential roundtrips)
    const studentIds = cleanRecords.map((r) => r.studentId);
    const [allDayRecords, existingDailyRows] = await Promise.all([
      prisma.attendanceRecord.findMany({
        where: {
          session: { classId: cs.classId, date: dateStr },
          studentId: { in: studentIds },
        },
        select: { studentId: true, status: true },
      }),
      prisma.dailyAttendance.findMany({
        where: {
          classId: cs.classId,
          date: dateStr,
          studentId: { in: studentIds },
        },
        select: { id: true, studentId: true, status: true },
      }),
    ]);

    const dayStatusesByStudent = new Map<string, Set<string>>();
    for (const rec of allDayRecords) {
      let set = dayStatusesByStudent.get(rec.studentId);
      if (!set) {
        set = new Set();
        dayStatusesByStudent.set(rec.studentId, set);
      }
      set.add(rec.status);
    }

    const existingDailyByStudent = new Map(existingDailyRows.map((d) => [d.studentId, d]));
    const toCreateDaily: { classId: string; studentId: string; date: string; status: string; createdById: string }[] = [];
    const dailyUpdates: Promise<any>[] = [];

    for (const r of cleanRecords) {
      const existingDaily = existingDailyByStudent.get(r.studentId);
      const statusSet = dayStatusesByStudent.get(r.studentId) || new Set([r.status]);
      let resolvedDailyStatus: string;
      if (statusSet.has('PRESENT')) {
        resolvedDailyStatus = 'PRESENT';
      } else if (statusSet.has('LEAVE') || existingDaily?.status === 'LEAVE') {
        resolvedDailyStatus = 'LEAVE';
      } else {
        resolvedDailyStatus = 'ABSENT';
      }

      if (!existingDaily) {
        toCreateDaily.push({
          classId: cs.classId,
          studentId: r.studentId,
          date: dateStr,
          status: resolvedDailyStatus,
          createdById: userId,
        });
      } else if (existingDaily.status !== resolvedDailyStatus) {
        dailyUpdates.push(
          prisma.dailyAttendance.update({
            where: { id: existingDaily.id },
            data: { status: resolvedDailyStatus },
          })
        );
      }
    }

    await Promise.all([
      toCreateDaily.length > 0 ? prisma.dailyAttendance.createMany({ data: toCreateDaily }) : Promise.resolve(),
      ...dailyUpdates,
    ]);

    // Generate WhatsApp Notification Links for Absent Students
    const absentRecords = cleanRecords.filter((r) => r.status === 'ABSENT' || r.status === 'LEAVE');
    const absentStudents = await prisma.student.findMany({
      where: { id: { in: absentRecords.map((r) => r.studentId) } },
    });

    const whatsappAlerts = absentStudents.map((st) => {
      const phone = st.parentPhone || st.phone || '';
      const formattedPhone = formatWhatsAppPhone(phone);
      const statusText = absentRecords.find((r) => r.studentId === st.id)?.status || 'ABSENT';
      const text = `Sirajul Huda College Alert: Your ward ${st.name} (Reg No: ${st.registerNumber}) was marked ${statusText} for period ${period || 1} (${cs.subject.name}) on ${dateStr}.`;

      return {
        studentId: st.id,
        studentName: st.name,
        registerNumber: st.registerNumber,
        phone,
        messageText: text,
        whatsappUrl: formattedPhone ? `https://wa.me/${formattedPhone}?text=${encodeURIComponent(text)}` : null,
      };
    });

    res.json({
      message: isUpdated
        ? 'Pre-existing attendance record & syllabus log updated successfully'
        : 'Attendance session and syllabus log saved successfully',
      sessionId: session.id,
      isUpdated,
      whatsappAlerts,
    });
  } catch (error: any) {
    console.error('Error saving attendance session:', error);
    res.status(500).json({ error: error.message || 'Failed to save attendance session' });
  }
};

export const saveDailyAttendance = async (req: Request, res: Response) => {
  try {
    const { classId, date, records } = req.body;
    const reqUser = (req as any).user;
    const userId = reqUser.id;

    if (!classId || !date || !records || !Array.isArray(records)) {
      return res.status(400).json({ error: 'classId, date, and student records array are required' });
    }

    // Enforce teacher class assignment (Admins can mark any class)
    if (reqUser.role !== 'ADMIN') {
      const teacherProfile = await prisma.teacher.findFirst({ where: { userId } });
      if (!teacherProfile) {
        return res.status(403).json({ error: 'Permission denied. No teacher profile is linked to your account.' });
      }
      const assignedToClass = await prisma.classSubject.findFirst({
        where: { classId, teacherId: teacherProfile.id, active: true },
      });
      if (!assignedToClass) {
        return res.status(403).json({ error: 'Permission denied. You are not assigned to this class.' });
      }
    }

    for (const r of records) {
      if (!r?.studentId || !VALID_STATUSES.has(r.status)) {
        return res.status(400).json({ error: 'Each daily attendance record must have a valid studentId and status (PRESENT, ABSENT, or LEAVE).' });
      }
    }

    const dateStr = String(date).trim();

    // Check if this date is declared as leave / holiday for this class
    const declaredLeave = await checkClassLeaveForDate(classId, dateStr);
    if (declaredLeave) {
      const cls = await prisma.class.findUnique({ where: { id: classId } });
      const isClassSpecific = declaredLeave.type && declaredLeave.type.startsWith('CLASS_LEAVE:');
      const msg = isClassSpecific
        ? `Daily attendance cannot be marked: This day (${dateStr}) is declared as leave for Class ${cls?.name || ''} because of: "${declaredLeave.title}".`
        : `Daily attendance cannot be marked: This day (${dateStr}) is declared as college-wide holiday/leave because of: "${declaredLeave.title}".`;
      return res.status(409).json({
        error: msg,
        isDeclaredLeave: true,
        leaveReason: declaredLeave.title,
      });
    }

    // Batched daily attendance save (1 read + 1 createMany + only changed updates)
    const studentIds = records.map((r: any) => String(r.studentId));
    const existingRows = await prisma.dailyAttendance.findMany({
      where: { classId, date: dateStr, studentId: { in: studentIds } },
      select: { id: true, studentId: true, status: true },
    });
    const existingByStudent = new Map(existingRows.map((d) => [d.studentId, d]));

    const toCreate: { classId: string; studentId: string; date: string; status: string; createdById: string }[] = [];
    const updates: Promise<any>[] = [];

    for (const r of records) {
      const sid = String(r.studentId);
      const existing = existingByStudent.get(sid);
      if (!existing) {
        toCreate.push({ classId, studentId: sid, date: dateStr, status: r.status, createdById: userId });
      } else if (existing.status !== r.status) {
        updates.push(
          prisma.dailyAttendance.update({ where: { id: existing.id }, data: { status: r.status } })
        );
      }
    }

    await Promise.all([
      toCreate.length > 0 ? prisma.dailyAttendance.createMany({ data: toCreate }) : Promise.resolve(),
      ...updates,
    ]);

    res.json({ message: 'Daily attendance saved successfully' });
  } catch (error: any) {
    res.status(500).json({ error: error.message || 'Failed to save daily attendance' });
  }
};

export const getDailyAttendance = async (req: Request, res: Response) => {
  try {
    const { classId, date } = req.query;
    if (!classId || !date) {
      return res.status(400).json({ error: 'classId and date are required' });
    }

    const records = await prisma.dailyAttendance.findMany({
      where: {
        classId: String(classId),
        date: String(date),
      },
      include: {
        student: true,
      },
    });

    res.json(records);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch daily attendance' });
  }
};

export const getAttendanceSessions = async (req: Request, res: Response) => {
  try {
    const { classId, subjectId, classSubjectId, date } = req.query;
    const where: any = {};

    if (classSubjectId) where.classSubjectId = String(classSubjectId);
    if (classId) where.classId = String(classId);
    if (subjectId) where.subjectId = String(subjectId);
    if (date) where.date = String(date);

    const sessions = await prisma.attendanceSession.findMany({
      where,
      include: {
        class: true,
        classSubject: {
          include: {
            subject: true,
            teacher: true,
          },
        },
        records: {
          include: {
            student: true,
          },
        },
      },
      orderBy: { date: 'desc' },
      take: 50,
    });

    res.json(sessions);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch attendance sessions' });
  }
};

export const getSessionById = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const session = await prisma.attendanceSession.findUnique({
      where: { id },
      include: {
        class: true,
        classSubject: {
          include: {
            subject: true,
            teacher: true,
          },
        },
        records: {
          include: {
            student: true,
          },
        },
      },
    });

    if (!session) return res.status(404).json({ error: 'Session not found' });
    res.json(session);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch session' });
  }
};

export const deleteSession = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    await prisma.attendanceSession.delete({ where: { id } });
    res.json({ message: 'Attendance session deleted successfully' });
  } catch (error) {
    res.status(500).json({ error: 'Failed to delete attendance session' });
  }
};

// Feature 3: Syllabus Log Endpoint
export const getSyllabusLog = async (req: Request, res: Response) => {
  try {
    const { classId, subjectId } = req.query;
    const where: any = {};
    if (classId) where.classId = String(classId);
    if (subjectId) where.subjectId = String(subjectId);

    const sessions = await prisma.attendanceSession.findMany({
      where,
      include: {
        class: true,
        classSubject: {
          include: { subject: true, teacher: true },
        },
      },
      orderBy: { date: 'desc' },
    });

    const syllabusLogs = sessions.map((s) => ({
      sessionId: s.id,
      date: s.date,
      period: s.period,
      className: s.class.name,
      subjectName: s.classSubject.subject.name,
      arabicName: s.classSubject.subject.arabicName,
      teacherName: s.classSubject.teacher.name,
      topicTaught: s.topicTaught || 'Regular Period Class',
      kitabPage: s.kitabPage || 'N/A',
    }));

    res.json(syllabusLogs);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch syllabus progress logs' });
  }
};

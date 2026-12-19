import { Response } from 'express';
import XLSX from 'xlsx';
import { prisma } from '../utils/prisma';
import { AuthRequest } from '../middleware/auth';
import { calculateNetWorkingDaysForMonth } from './holidayController';

// Helper to look up key in object case-insensitively with flexible column names
function getRowValue(row: Record<string, any>, possibleKeys: string[]): string {
  const rowKeys = Object.keys(row);
  for (const key of possibleKeys) {
    // Exact match
    if (row[key] !== undefined && row[key] !== null) {
      return String(row[key]).trim();
    }
    // Case-insensitive match or substring match without spaces/underscores
    const cleanTarget = key.toLowerCase().replace(/[^a-z0-9]/g, '');
    const foundKey = rowKeys.find((k) => k.toLowerCase().replace(/[^a-z0-9]/g, '') === cleanTarget);
    if (foundKey && row[foundKey] !== undefined && row[foundKey] !== null) {
      return String(row[foundKey]).trim();
    }
  }
  return '';
}

// Export Monthly Attendance Report to Excel
export const exportMonthlyReportToExcel = async (req: AuthRequest, res: Response) => {
  try {
    const { classId, monthId } = req.query;
    if (!classId || !monthId) {
      return res.status(400).json({ error: 'Class and Month are required' });
    }

    const [cls, month, settings] = await Promise.all([
      prisma.class.findUnique({ where: { id: String(classId) }, include: { academicYear: true } }),
      prisma.academicMonth.findUnique({ where: { id: String(monthId) } }),
      prisma.systemSettings.findFirst(),
    ]);

    if (!cls || !month) {
      return res.status(404).json({ error: 'Class or Month not found' });
    }

    const monthMap: Record<string, number> = {
      january: 0, february: 1, march: 2, april: 3, may: 4, june: 5,
      july: 6, august: 7, september: 8, october: 9, november: 10, december: 11,
    };
    const monthIdx = monthMap[month.monthName.toLowerCase()] ?? 6;
    const startDate = new Date(Date.UTC(month.year, monthIdx, 1));
    const endDate = new Date(Date.UTC(month.year, monthIdx + 1, 0, 23, 59, 59));
    const startStr = startDate.toISOString().split('T')[0];
    const endStr = endDate.toISOString().split('T')[0];

    // Batch fetch EVERYTHING for the Excel export in ONE parallel roundtrip (instead of 700+ N+1 queries)
    const [
      students,
      classSubjects,
      totalWorkingDays,
      sessions,
      attendanceRecords,
      dailyRecords,
      teacherAbsences,
    ] = await Promise.all([
      prisma.student.findMany({
        where: { classId: cls.id, active: true },
        orderBy: { rollNumber: 'asc' },
      }),
      prisma.classSubject.findMany({
        where: { classId: cls.id, active: true },
        include: {
          subject: true,
          teacher: true,
          subjectMonthlyConfigs: { where: { monthId: month.id } },
        },
        orderBy: { subject: { name: 'asc' } },
      }),
      calculateNetWorkingDaysForMonth(month.id, cls.id),
      prisma.attendanceSession.findMany({
        where: { classId: cls.id, date: { gte: startStr, lte: endStr } },
        select: { classSubjectId: true },
      }),
      prisma.attendanceRecord.findMany({
        where: { session: { classId: cls.id, date: { gte: startStr, lte: endStr } } },
        select: { studentId: true, status: true, session: { select: { classSubjectId: true } } },
      }),
      prisma.dailyAttendance.findMany({
        where: { classId: cls.id, date: { gte: startStr, lte: endStr } },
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
        subjectName: cs.subject.name,
        arabicName: cs.subject.arabicName || cs.subject.name,
        teacherName: cs.teacher.name,
        availableClasses: available,
        takenClasses: takenCount,
        notTakenClasses: notTaken,
      };
    });

    const grandTotalTaken = subjectSummaries.reduce((sum, s) => sum + s.takenClasses, 0);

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

    const excelRows: any[][] = [];
    excelRows.push([`${settings?.collegeName || 'Sirajul Huda College'} - CLASS ${cls.name} ATTENDANCE REPORT (${month.monthName.toUpperCase()} ${month.year})`]);
    excelRows.push([]);

    const mainHeaders = ['SL NO', 'R.NO', 'NAME'];
    for (const sub of subjectSummaries) {
      mainHeaders.push(sub.subjectName, '%');
    }
    mainHeaders.push(
      'SESSION ATTENDED (PERIODS)',
      'OFFICIAL PERIOD LEAVES',
      'NET PERIODS',
      'SESSION WISE %',
      'WORKING DAYS',
      'PRESENT DAYS',
      'OFFICIAL LEAVE DAYS',
      'ABSENT DAYS',
      'NET WORKING DAYS',
      'DAY WISE %'
    );
    excelRows.push(mainHeaders);

    for (let i = 0; i < students.length; i++) {
      const student = students[i];
      const stuPeriodMap = periodCounts.get(student.id);
      let grandTotalAttended = 0;
      let totalStudentSubjectLeaves = 0;
      const row: any[] = [i + 1, student.registerNumber, student.name];

      for (const sub of subjectSummaries) {
        const bucket = stuPeriodMap?.get(sub.classSubjectId);
        const attendedCount = bucket?.present || 0;
        const leaveCount = bucket?.leave || 0;

        grandTotalAttended += attendedCount;
        totalStudentSubjectLeaves += leaveCount;

        const netTaken = Math.max(0, sub.takenClasses - leaveCount);
        const pct = netTaken > 0 ? `${Math.min(100, (attendedCount / netTaken) * 100).toFixed(2)}%` : '0%';
        row.push(attendedCount, pct);
      }

      const netGrandTotalTaken = Math.max(0, grandTotalTaken - totalStudentSubjectLeaves);
      const sessionWisePct = netGrandTotalTaken > 0
        ? `${Math.min(100, (grandTotalAttended / netGrandTotalTaken) * 100).toFixed(2)}%`
        : '0%';

      const stuDaily = dailyByStudent.get(student.id);
      const presentDays = stuDaily?.presentDays || 0;
      const leaveDates = stuDaily?.leaveDates || [];
      const studentDailyLeave = leaveDates.length;
      const extraStudentLeaveDates = leaveDates.filter((d) => !teacherAbsenceDateSet.has(d)).length;

      const netWorkingDays = Math.max(0, totalWorkingDays - distinctTeacherAbsenceDates - extraStudentLeaveDates);
      const absentDays = Math.max(0, netWorkingDays - presentDays);
      const dayWisePct = netWorkingDays > 0
        ? `${Math.min(100, (presentDays / netWorkingDays) * 100).toFixed(2)}%`
        : '0%';

      row.push(
        grandTotalAttended,
        totalStudentSubjectLeaves,
        netGrandTotalTaken,
        sessionWisePct,
        totalWorkingDays,
        presentDays,
        studentDailyLeave,
        absentDays,
        netWorkingDays,
        dayWisePct
      );
      excelRows.push(row);
    }

    excelRows.push([]);
    excelRows.push(['SUBJECT SUMMARY TABLE']);
    excelRows.push(['SL NO', 'SUBJECT NAME', 'USTHAD / TEACHER', 'AVAILABLE CLASS', 'TAKEN CLASS', "N'T TAKEN"]);

    for (const sub of subjectSummaries) {
      excelRows.push([
        sub.slNo,
        sub.subjectName,
        sub.teacherName,
        sub.availableClasses,
        sub.takenClasses,
        sub.notTakenClasses,
      ]);
    }

    const worksheet = XLSX.utils.aoa_to_sheet(excelRows);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, `${cls.name}_${month.monthName}`);

    const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="Attendance_Report_${cls.name}_${month.monthName}_${month.year}.xlsx"`);
    res.send(buffer);
  } catch (error: any) {
    res.status(500).json({ error: error.message || 'Failed to export Excel report' });
  }
};

// Import Data from Excel File (Ultra Flexible Header Matching)
export const importExcelData = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'Please upload an Excel file (.xlsx / .csv)' });
    }

    const workbook = XLSX.read(req.file.buffer, { type: 'buffer' });
    const sheetName = workbook.SheetNames[0];
    const sheet = workbook.Sheets[sheetName];
    const jsonData = XLSX.utils.sheet_to_json<any>(sheet);

    if (!jsonData || jsonData.length === 0) {
      return res.status(400).json({ error: 'Uploaded file contains no valid data rows' });
    }

    const targetDefaultClass = String(req.body.className || 'D-3').trim();
    const importedStudents: any[] = [];
    const errors: string[] = [];
    let successCount = 0;

    for (let index = 0; index < jsonData.length; index++) {
      const row = jsonData[index];

      // Flexible column key resolution
      let name = getRowValue(row, ['StudentName', 'Student Name', 'Name', 'NAME', 'Full Name', 'Student_Name']);
      let registerNumber = getRowValue(row, [
        'RegisterNumber', 'Register Number', 'RegNo', 'Reg No', 'RegisterNo', 'R.NO', 'Reg_No',
        'Registration Number', 'ADM', 'AdmissionNo', 'Admission Number', 'ID',
      ]);
      let className = getRowValue(row, ['ClassName', 'Class Name', 'Class', 'CLASS', 'Class_Name', 'Grade', 'Batch']);
      let rollNumberStr = getRowValue(row, ['RollNumber', 'Roll Number', 'RollNo', 'Roll No', 'SL NO', 'Sl No', 'R.NO', 'Roll']);
      let parentPhone = getRowValue(row, ['ParentPhone', 'Parent Phone', 'Phone', 'Mobile', 'Contact', 'Parent Contact']);

      // Fallbacks
      if (!className) className = targetDefaultClass;
      if (!name) {
        errors.push(`Row ${index + 2}: Missing student name`);
        continue;
      }
      if (!registerNumber) {
        registerNumber = `SHC-${className.replace(/[^a-zA-Z0-9]/g, '')}-${String(index + 1).padStart(3, '0')}`;
      }

      const rollNumber = Number(rollNumberStr) || index + 1;

      // Find or create class
      let cls = await prisma.class.findFirst({ where: { name: className } });
      if (!cls) {
        let currentYear = await prisma.academicYear.findFirst({ where: { isCurrent: true } });
        if (!currentYear) {
          currentYear = await prisma.academicYear.create({
            data: { name: '2026-2027', startDate: new Date('2026-06-01'), endDate: new Date('2027-04-30'), isCurrent: true },
          });
        }
        cls = await prisma.class.create({
          data: { name: className, academicYearId: currentYear.id, active: true },
        });
      }

      // Upsert student into database
      try {
        const student = await prisma.student.upsert({
          where: { registerNumber },
          update: { name, rollNumber, classId: cls.id, parentPhone: parentPhone || undefined },
          create: { registerNumber, rollNumber, name, classId: cls.id, parentPhone: parentPhone || undefined, active: true },
        });
        importedStudents.push(student);
        successCount++;
      } catch (err: any) {
        errors.push(`Row ${index + 2}: Error importing ${name} (${registerNumber}): ${err.message}`);
      }
    }

    res.json({
      message: `Import completed. ${successCount} students added to database successfully!`,
      count: successCount,
      successCount,
      errorsCount: errors.length,
      errors,
      importedStudents,
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message || 'Failed to process Excel import' });
  }
};

// Import Subjects Master & Class Assignments from Excel File
export const importSubjectsExcel = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'Please upload an Excel file (.xlsx / .csv)' });
    }

    const workbook = XLSX.read(req.file.buffer, { type: 'buffer' });
    const sheetName = workbook.SheetNames[0];
    const sheet = workbook.Sheets[sheetName];
    const jsonData = XLSX.utils.sheet_to_json<any>(sheet);

    if (!jsonData || jsonData.length === 0) {
      return res.status(400).json({ error: 'Uploaded file contains no valid data rows' });
    }

    const importedSubjects: any[] = [];
    const errors: string[] = [];
    let successCount = 0;

    for (let index = 0; index < jsonData.length; index++) {
      const row = jsonData[index];

      let name = getRowValue(row, ['SubjectName', 'Subject Name', 'Name', 'SUBJECT', 'Subject_Name', 'Title', 'Subject']);
      let arabicName = getRowValue(row, ['ArabicName', 'Arabic Name', 'Arabic', 'Name Arabic', 'Arabic_Name', 'الاسم بالعربية']);
      let code = getRowValue(row, ['Code', 'SubjectCode', 'Subject Code', 'CODE', 'Code_No', 'Subject_Code']);
      let className = getRowValue(row, ['ClassName', 'Class Name', 'Class', 'CLASS', 'Class_Name', 'Grade']);
      let teacherName = getRowValue(row, ['TeacherName', 'Teacher Name', 'Teacher', 'TEACHER', 'Usthad', 'Teacher_Name']);

      if (!name) {
        errors.push(`Row ${index + 2}: Missing subject name`);
        continue;
      }

      if (!arabicName) {
        arabicName = name;
      }

      if (!code) {
        const cleanSlug = name.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 6);
        code = `SUB-${cleanSlug || 'GEN'}-${String(index + 101).padStart(3, '0')}`;
      }

      try {
        const existingSubject = await prisma.subject.findFirst({
          where: { OR: [{ code }, { name }] },
        });

        let subject;
        if (existingSubject) {
          subject = await prisma.subject.update({
            where: { id: existingSubject.id },
            data: { name, arabicName, active: true },
          });
        } else {
          subject = await prisma.subject.create({
            data: { code, name, arabicName, active: true },
          });
        }

        // Optional: Assign to Class & Teacher if provided in row
        if (className || teacherName) {
          let cls = null;
          if (className) {
            cls = await prisma.class.findFirst({ where: { name: className } });
            if (!cls) {
              let currentYear = await prisma.academicYear.findFirst({ where: { isCurrent: true } });
              if (!currentYear) {
                currentYear = await prisma.academicYear.create({
                  data: { name: '2026-2027', startDate: new Date('2026-06-01'), endDate: new Date('2027-04-30'), isCurrent: true },
                });
              }
              cls = await prisma.class.create({
                data: { name: className, academicYearId: currentYear.id, active: true },
              });
            }
          }

          let teacher = null;
          if (teacherName) {
            teacher = await prisma.teacher.findFirst({
              where: { OR: [{ name: teacherName }, { code: teacherName }] },
            });
            if (!teacher) {
              const teacherCode = `TCH-${String(index + 100).padStart(3, '0')}`;
              teacher = await prisma.teacher.create({
                data: { name: teacherName, code: teacherCode, active: true },
              });
            }
          }

          if (cls && teacher) {
            await prisma.classSubject.upsert({
              where: { classId_subjectId: { classId: cls.id, subjectId: subject.id } },
              update: { teacherId: teacher.id, active: true },
              create: { classId: cls.id, subjectId: subject.id, teacherId: teacher.id, active: true },
            });
          }
        }

        importedSubjects.push(subject);
        successCount++;
      } catch (err: any) {
        errors.push(`Row ${index + 2}: Error importing subject ${name}: ${err.message}`);
      }
    }

    res.json({
      message: `Import completed. ${successCount} subjects processed into database successfully!`,
      count: successCount,
      successCount,
      errorsCount: errors.length,
      errors,
      importedSubjects,
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message || 'Failed to process subject Excel import' });
  }
};


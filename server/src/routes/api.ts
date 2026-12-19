import { Router } from 'express';
import multer from 'multer';
import { login, me, registerTeacher } from '../controllers/authController';
import {
  getAcademicYears, createAcademicYear, updateAcademicYear, deleteAcademicYear,
  getAcademicMonths, createAcademicMonth, updateAcademicMonth,
  getSubjectMonthlyConfigs, updateSubjectMonthlyConfig,
  getSettings, updateSettings,
} from '../controllers/academicController';
import { getClasses, getClassById, createClass, updateClass, deleteClass, promoteStudents } from '../controllers/classController';
import {
  getStudents, getStudentById, createStudent, updateStudent, deleteStudent,
  getStudentCertificate, getStudentRemarks, addStudentRemark, deleteStudentRemark,
} from '../controllers/studentController';
import { getSubjects, createSubject, updateSubject, deleteSubject } from '../controllers/subjectController';
import {
  getTeachers, createTeacher, updateTeacher, deleteTeacher, approveTeacher,
  getTeacherAttendance, saveTeacherAttendance, deleteTeacherAttendance,
} from '../controllers/teacherController';
import { getClassSubjects, assignSubjectToClass, updateClassSubject, removeSubjectFromClass, batchAssignSubjects, copyClassSubjectAssignments } from '../controllers/classSubjectController';
import {
  saveAttendanceSession, saveDailyAttendance, getDailyAttendance,
  getAttendanceSessions, getSessionById, deleteSession,
  getSyllabusLog, checkClassLeaveEndpoint,
} from '../controllers/attendanceController';
import { getMonthlyAttendanceReport, getDashboardStats, getStudentsAtRisk } from '../controllers/reportController';
import { exportMonthlyReportToExcel, importExcelData, importSubjectsExcel } from '../controllers/importExportController';
import { getPublicStudentAttendance, getPublicStudentCertificate, seedSystem, cleanResetSystem } from '../controllers/publicController';
import { getUsers, createUser, updateUser, deleteUser, getFailedLoginAttempts } from '../controllers/userController';
import { getHolidays, createHoliday, deleteHoliday, getCalendarMonthGrid } from '../controllers/holidayController';
import { getDatabaseOverview, getDatabaseTableData, exportFullDatabaseBackup, exportZipDatabaseBackup, restoreFullDatabaseBackup } from '../controllers/databaseController';
import { authenticateToken, requireAdmin } from '../middleware/auth';
import { createRateLimiter } from '../middleware/rateLimit';

const router = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 },
});

const authLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 25,
  message: 'Too many authentication attempts. Please wait a few minutes and try again.',
});

const publicLookupLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  max: 40,
  message: 'Too many lookup requests. Please wait a moment and try again.',
});

// 1. PUBLIC ROUTES (No Token Required — Read-Only & Rate-Limited)
router.post('/auth/login', authLimiter, login);
router.post('/auth/register', authLimiter, registerTeacher);
router.get('/public/student-attendance', publicLookupLimiter, getPublicStudentAttendance);
router.get('/public/student-certificate', publicLookupLimiter, getPublicStudentCertificate);
router.get('/public/academic-months', publicLookupLimiter, getAcademicMonths);

// 2. AUTHENTICATED ROUTES
router.use(authenticateToken);
router.get('/auth/me', me);

// Admin Maintenance Routes (Previously dangerous public GET routes)
router.post('/admin/seed', requireAdmin, seedSystem);
router.post('/admin/clean-reset', requireAdmin, cleanResetSystem);

// Interactive Database Inspector & Backup Routes (Super Admin Only)
router.get('/database/overview', requireAdmin, getDatabaseOverview);
router.get('/database/table/:tableName', requireAdmin, getDatabaseTableData);
router.get('/database/backup', requireAdmin, exportFullDatabaseBackup);
router.get('/database/backup-zip', requireAdmin, exportZipDatabaseBackup);
router.post('/database/restore', requireAdmin, upload.single('file'), restoreFullDatabaseBackup);

// Interactive Month Calendar Grid API Route
router.get('/calendar/month-grid', getCalendarMonthGrid);

// Holiday & Leave Management Routes
router.get('/holidays', getHolidays);
router.post('/holidays', requireAdmin, createHoliday);
router.delete('/holidays/:id', requireAdmin, deleteHoliday);

// User Management & Failed Login Attempt Tracking (Admin Only)
router.get('/users', requireAdmin, getUsers);
router.get('/users/failed-logins', requireAdmin, getFailedLoginAttempts);
router.post('/users', requireAdmin, createUser);
router.put('/users/:id', requireAdmin, updateUser);
router.delete('/users/:id', requireAdmin, deleteUser);

// Academic & Settings Routes
router.get('/academic-years', getAcademicYears);
router.post('/academic-years', requireAdmin, createAcademicYear);
router.put('/academic-years/:id', requireAdmin, updateAcademicYear);
router.delete('/academic-years/:id', requireAdmin, deleteAcademicYear);
router.get('/academic-months', getAcademicMonths);
router.post('/academic-months', requireAdmin, createAcademicMonth);
router.put('/academic-months/:id', requireAdmin, updateAcademicMonth);

router.get('/subject-configs', getSubjectMonthlyConfigs);
router.post('/subject-configs', requireAdmin, updateSubjectMonthlyConfig);

router.get('/settings', getSettings);
router.put('/settings', requireAdmin, updateSettings);

// Class Routes
router.get('/classes', getClasses);
router.post('/classes/promote', requireAdmin, promoteStudents);
router.get('/classes/:id', getClassById);
router.post('/classes', requireAdmin, createClass);
router.put('/classes/:id', requireAdmin, updateClass);
router.delete('/classes/:id', requireAdmin, deleteClass);

// Student Routes, Certificates & Remarks
router.get('/students', getStudents);
router.get('/students/:id', getStudentById);
router.get('/students/:id/certificate', getStudentCertificate);
router.get('/students/:id/remarks', getStudentRemarks);
router.post('/students/:id/remarks', addStudentRemark);
router.delete('/students/remarks/:remarkId', deleteStudentRemark);
router.post('/students', requireAdmin, createStudent);
router.put('/students/:id', requireAdmin, updateStudent);
router.delete('/students/:id', requireAdmin, deleteStudent);

// Subject Routes
router.get('/subjects', getSubjects);
router.post('/subjects', requireAdmin, createSubject);
router.put('/subjects/:id', requireAdmin, updateSubject);
router.delete('/subjects/:id', requireAdmin, deleteSubject);

// Teacher Routes & Teacher Attendance
router.get('/teachers', getTeachers);
router.post('/teachers', requireAdmin, createTeacher);
router.put('/teachers/:id', requireAdmin, updateTeacher);
router.put('/teachers/:id/approve', requireAdmin, approveTeacher);
router.delete('/teachers/:id', requireAdmin, deleteTeacher);
router.get('/teacher-attendance', getTeacherAttendance);
router.post('/teacher-attendance', saveTeacherAttendance);
router.delete('/teacher-attendance/:id', deleteTeacherAttendance);

// Class-Subject Assignment Routes
router.get('/class-subjects', getClassSubjects);
router.post('/class-subjects', requireAdmin, assignSubjectToClass);
router.put('/class-subjects/:id', requireAdmin, updateClassSubject);
router.post('/class-subjects/batch', requireAdmin, batchAssignSubjects);
router.post('/class-subjects/copy', requireAdmin, copyClassSubjectAssignments);
router.delete('/class-subjects/:id', requireAdmin, removeSubjectFromClass);

// Attendance & Syllabus Routes
router.get('/attendance/check-leave', checkClassLeaveEndpoint);
router.post('/attendance/session', saveAttendanceSession);
router.post('/attendance/daily', saveDailyAttendance);
router.get('/attendance/daily', getDailyAttendance);
router.get('/attendance/sessions', getAttendanceSessions);
router.get('/attendance/sessions/:id', getSessionById);
router.get('/attendance/syllabus-log', getSyllabusLog);
router.delete('/attendance/sessions/:id', requireAdmin, deleteSession);

// Reports & Dashboard Routes
router.get('/reports/monthly', getMonthlyAttendanceReport);
router.get('/reports/dashboard', getDashboardStats);
router.get('/reports/at-risk', getStudentsAtRisk);

// Import & Export Routes
router.get('/export/excel', exportMonthlyReportToExcel);
router.post('/import/excel', requireAdmin, upload.single('file'), importExcelData);
router.post('/import/subjects', requireAdmin, upload.single('file'), importSubjectsExcel);

export default router;

import { Response } from 'express';
import bcrypt from 'bcryptjs';
import { prisma } from '../utils/prisma';
import { getUserLimits } from '../utils/limits';
import { AuthRequest } from '../middleware/auth';

export const getTeachers = async (_req: AuthRequest, res: Response) => {
  try {
    const teachers = await prisma.teacher.findMany({
      include: {
        user: { select: { email: true, role: true, isApproved: true } },
        classSubjects: {
          include: {
            class: true,
            subject: true,
          },
        },
      },
      orderBy: { name: 'asc' },
    });
    res.json(teachers);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch teachers' });
  }
};

export const createTeacher = async (req: AuthRequest, res: Response) => {
  try {
    const { name, code, email, password } = req.body;

    // Enforce configurable Teachers Limit from SystemSettings
    const { maxTeachers } = await getUserLimits();
    const currentTeacherCount = await prisma.teacher.count();
    if (currentTeacherCount >= maxTeachers) {
      return res.status(400).json({ error: `Maximum limit of ${maxTeachers} teachers reached. Increase the limit in User Management or System Settings to add more.` });
    }

    if (!name || !code) {
      return res.status(400).json({ error: 'Teacher name and code are required' });
    }

    const existingCode = await prisma.teacher.findUnique({ where: { code } });
    if (existingCode) {
      return res.status(400).json({ error: `Teacher code ${code} already exists` });
    }

    let userId: string | undefined = undefined;

    if (email && password) {
      const cleanEmail = String(email).trim().toLowerCase();
      const rawPassword = String(password);
      if (rawPassword.length < 6) {
        return res.status(400).json({ error: 'Password must be at least 6 characters long' });
      }

      const teacherUserCount = await prisma.user.count({ where: { role: 'TEACHER' } });
      if (teacherUserCount >= maxTeachers) {
        return res.status(400).json({ error: `Maximum limit of ${maxTeachers} Teacher login account(s) reached. Increase the limit in User Management or System Settings to add more.` });
      }

      const existingUser = await prisma.user.findUnique({ where: { email: cleanEmail } });
      if (existingUser) {
        return res.status(400).json({ error: `Email ${cleanEmail} is already registered` });
      }

      const passwordHash = await bcrypt.hash(rawPassword, 10);
      const user = await prisma.user.create({
        data: {
          email: cleanEmail,
          name: String(name).trim(),
          passwordHash,
          role: 'TEACHER',
        },
      });
      userId = user.id;
    }

    const teacher = await prisma.teacher.create({
      data: {
        name,
        code,
        userId,
        active: true,
      },
      include: { user: { select: { email: true, role: true } } },
    });

    res.status(201).json(teacher);
  } catch (error: any) {
    res.status(400).json({ error: error.message || 'Failed to create teacher' });
  }
};

export const updateTeacher = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const { name, code, active, email, password } = req.body;

    if (code) {
      const existing = await prisma.teacher.findFirst({
        where: { code, NOT: { id } },
      });
      if (existing) {
        return res.status(400).json({ error: `Teacher code ${code} already exists` });
      }
    }

    const currentTeacher = await prisma.teacher.findUnique({ where: { id }, include: { user: true } });
    if (!currentTeacher) {
      return res.status(404).json({ error: 'Teacher not found' });
    }

    if (email) {
      const cleanEmail = String(email).trim().toLowerCase();
      if (password && String(password).length < 6) {
        return res.status(400).json({ error: 'Password must be at least 6 characters long' });
      }
      if (currentTeacher.userId) {
        const dup = await prisma.user.findFirst({
          where: { email: cleanEmail, NOT: { id: currentTeacher.userId } },
        });
        if (dup) {
          return res.status(400).json({ error: `Email ${cleanEmail} is already in use` });
        }
        await prisma.user.update({
          where: { id: currentTeacher.userId },
          data: {
            email: cleanEmail,
            name: name || currentTeacher.name,
            ...(password && { passwordHash: await bcrypt.hash(String(password), 10) }),
          },
        });
      } else {
        if (!password || String(password).length < 6) {
          return res.status(400).json({ error: 'A password of at least 6 characters is required to create a login account' });
        }
        const dup = await prisma.user.findUnique({ where: { email: cleanEmail } });
        if (dup) {
          return res.status(400).json({ error: `Email ${cleanEmail} is already in use` });
        }
        const passwordHash = await bcrypt.hash(String(password), 10);
        const newUser = await prisma.user.create({
          data: {
            email: cleanEmail,
            name: name || currentTeacher.name,
            passwordHash,
            role: 'TEACHER',
          },
        });
        await prisma.teacher.update({
          where: { id },
          data: { userId: newUser.id },
        });
      }
    }

    const updated = await prisma.teacher.update({
      where: { id },
      data: {
        ...(name && { name }),
        ...(code && { code }),
        ...(active !== undefined && { active }),
      },
      include: { user: { select: { email: true, role: true } } },
    });

    res.json(updated);
  } catch (error: any) {
    res.status(400).json({ error: error.message || 'Failed to update teacher' });
  }
};

export const deleteTeacher = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const teacher = await prisma.teacher.findUnique({ where: { id } });
    if (teacher?.userId) {
      await prisma.user.delete({ where: { id: teacher.userId } });
    } else {
      await prisma.teacher.delete({ where: { id } });
    }
    res.json({ message: 'Teacher deleted successfully' });
  } catch (error: any) {
    res.status(400).json({ error: error.message || 'Failed to delete teacher' });
  }
};

export const approveTeacher = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const teacher = await prisma.teacher.findUnique({ where: { id }, include: { user: true } });
    if (!teacher) {
      return res.status(404).json({ error: 'Teacher not found' });
    }

    // Check configurable active teacher limit from SystemSettings
    const { maxTeachers } = await getUserLimits();
    const activeTeacherCount = await prisma.teacher.count({ where: { active: true } });
    if (!teacher.active && activeTeacherCount >= maxTeachers) {
      return res.status(400).json({ error: `Maximum limit of ${maxTeachers} active teachers reached. Increase the limit in User Management or System Settings, or deactivate a teacher first.` });
    }

    if (teacher.userId) {
      await prisma.user.update({
        where: { id: teacher.userId },
        data: { isApproved: true },
      });
    }

    const updated = await prisma.teacher.update({
      where: { id },
      data: { active: true },
      include: { user: { select: { email: true, role: true, isApproved: true } } },
    });

    res.json(updated);
  } catch (error: any) {
    res.status(400).json({ error: error.message || 'Failed to approve teacher' });
  }
};

export const getTeacherAttendance = async (req: AuthRequest, res: Response) => {
  try {
    const { teacherId, date } = req.query;
    const where: any = {};

    if (req.user?.role === 'ADMIN') {
      if (teacherId) where.teacherId = String(teacherId);
    } else {
      const myTeacher = await prisma.teacher.findFirst({ where: { userId: req.user?.id } });
      if (!myTeacher) {
        return res.json([]);
      }
      where.teacherId = myTeacher.id;
    }
    if (date) where.date = String(date);

    const records = await prisma.teacherAttendance.findMany({
      where,
      include: {
        teacher: true,
        class: true,
      },
      orderBy: { date: 'desc' },
    });

    res.json(records);
  } catch (error: any) {
    res.status(500).json({ error: error.message || 'Failed to fetch teacher attendance' });
  }
};

export const saveTeacherAttendance = async (req: AuthRequest, res: Response) => {
  try {
    let { teacherId, date, classId, period, status, reason } = req.body;

    if (!date) {
      return res.status(400).json({ error: 'Date is required' });
    }

    const userRole = req.user?.role;
    const userId = req.user?.id;

    if (userRole === 'ADMIN') {
      if (!teacherId) {
        return res.status(400).json({ error: 'Teacher ID is required' });
      }
    } else {
      // Logged-in teacher entering their own absence
      const myTeacher = await prisma.teacher.findFirst({
        where: { userId: userId },
      });

      if (myTeacher) {
        teacherId = myTeacher.id;
      } else {
        const userRec = await prisma.user.findUnique({ where: { id: userId } });
        const teacherByEmail = userRec?.email
          ? await prisma.teacher.findFirst({ where: { user: { email: userRec.email } } })
          : null;
        if (teacherByEmail) {
          teacherId = teacherByEmail.id;
        } else {
          return res.status(404).json({ error: 'No teacher profile is linked to your account. Please ask the Super Admin to link your profile.' });
        }
      }
    }

    const createdById = userId || 'system';

    const record = await prisma.teacherAttendance.create({
      data: {
        teacherId,
        date: String(date).trim(),
        classId: classId || null,
        period: period ? Number(period) : null,
        status: status || 'ABSENT',
        reason: reason ? String(reason).trim() : null,
        createdById,
      },
      include: {
        teacher: true,
        class: true,
      },
    });

    res.status(201).json(record);
  } catch (error: any) {
    res.status(400).json({ error: error.message || 'Failed to save teacher attendance' });
  }
};

export const deleteTeacherAttendance = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const existing = await prisma.teacherAttendance.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ error: 'Teacher attendance record not found' });
    }

    // Admin can delete any record; Teachers can delete records they logged themselves
    if (req.user?.role !== 'ADMIN' && existing.createdById !== req.user?.id) {
      return res.status(403).json({ error: 'Permission denied. You can only delete absence records you created.' });
    }

    await prisma.teacherAttendance.delete({ where: { id } });
    res.json({ message: 'Teacher attendance record deleted' });
  } catch (error: any) {
    res.status(400).json({ error: error.message || 'Failed to delete teacher attendance' });
  }
};


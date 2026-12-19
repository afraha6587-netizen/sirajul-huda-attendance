import { Response } from 'express';
import bcrypt from 'bcryptjs';
import { prisma } from '../utils/prisma';
import { getUserLimits } from '../utils/limits';
import { AuthRequest } from '../middleware/auth';

export const getUsers = async (_req: AuthRequest, res: Response) => {
  try {
    const users = await prisma.user.findMany({
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        isApproved: true,
        createdAt: true,
        teacher: { select: { id: true, name: true, code: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
    res.json(users);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch user accounts' });
  }
};

export const createUser = async (req: AuthRequest, res: Response) => {
  try {
    const { name, email, password, role } = req.body;

    if (!name || !email || !password || !role) {
      return res.status(400).json({ error: 'Name, Email/ID, Password, and Role are required' });
    }

    const cleanName = String(name).trim();
    const cleanEmail = String(email).trim().toLowerCase();
    const rawPassword = String(password);

    if (rawPassword.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters long' });
    }

    const targetRole = role === 'ADMIN' ? 'ADMIN' : 'TEACHER';
    const { maxAdmins, maxTeachers } = await getUserLimits();

    if (targetRole === 'ADMIN') {
      const adminCount = await prisma.user.count({ where: { role: 'ADMIN' } });
      if (adminCount >= maxAdmins) {
        return res.status(400).json({ error: `Maximum limit of ${maxAdmins} Super Admin(s) reached. Increase the user limit in User Management or System Settings to add more.` });
      }
    } else {
      const teacherUserCount = await prisma.user.count({ where: { role: 'TEACHER' } });
      if (teacherUserCount >= maxTeachers) {
        return res.status(400).json({ error: `Maximum limit of ${maxTeachers} Teacher account(s) reached. Increase the user limit in User Management or System Settings to add more.` });
      }
    }

    const existing = await prisma.user.findUnique({ where: { email: cleanEmail } });
    if (existing) {
      return res.status(400).json({ error: `User with Email/ID "${cleanEmail}" already exists` });
    }

    const passwordHash = await bcrypt.hash(rawPassword, 10);
    const user = await prisma.user.create({
      data: {
        name: cleanName,
        email: cleanEmail,
        passwordHash,
        role: targetRole,
      },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        createdAt: true,
      },
    });

    res.status(201).json(user);
  } catch (error: any) {
    res.status(400).json({ error: error.message || 'Failed to create user account' });
  }
};

export const updateUser = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const { name, email, password, role } = req.body;

    if (role === 'ADMIN' || role === 'TEACHER') {
      const { maxAdmins, maxTeachers } = await getUserLimits();
      if (role === 'ADMIN') {
        const adminCount = await prisma.user.count({ where: { role: 'ADMIN', NOT: { id } } });
        if (adminCount >= maxAdmins) {
          return res.status(400).json({ error: `Maximum limit of ${maxAdmins} Super Admin(s) reached. Increase the user limit to promote this account.` });
        }
      } else {
        const teacherUserCount = await prisma.user.count({ where: { role: 'TEACHER', NOT: { id } } });
        if (teacherUserCount >= maxTeachers) {
          return res.status(400).json({ error: `Maximum limit of ${maxTeachers} Teacher account(s) reached. Increase the user limit first.` });
        }
      }
    }

    const cleanEmail = email ? String(email).trim().toLowerCase() : undefined;
    if (cleanEmail) {
      const existing = await prisma.user.findFirst({ where: { email: cleanEmail, NOT: { id } } });
      if (existing) {
        return res.status(400).json({ error: `Email/ID "${cleanEmail}" is already in use` });
      }
    }

    const updatedData: any = {};
    if (name) updatedData.name = String(name).trim();
    if (cleanEmail) updatedData.email = cleanEmail;
    if (role === 'ADMIN' || role === 'TEACHER') updatedData.role = role;
    if (password) {
      const rawPassword = String(password);
      if (rawPassword.length < 6) {
        return res.status(400).json({ error: 'Password must be at least 6 characters long' });
      }
      updatedData.passwordHash = await bcrypt.hash(rawPassword, 10);
    }

    const user = await prisma.user.update({
      where: { id },
      data: updatedData,
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
      },
    });

    res.json(user);
  } catch (error: any) {
    res.status(400).json({ error: error.message || 'Failed to update user account' });
  }
};

export const deleteUser = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    if (req.user?.id === id) {
      return res.status(400).json({ error: 'You cannot delete your own logged-in admin account' });
    }

    await prisma.user.delete({ where: { id } });
    res.json({ message: 'User account deleted successfully' });
  } catch (error: any) {
    res.status(400).json({ error: error.message || 'Failed to delete user account' });
  }
};

export const getFailedLoginAttempts = async (_req: AuthRequest, res: Response) => {
  try {
    const attempts = await prisma.failedLoginAttempt.findMany({
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    res.json(attempts);
  } catch (error: any) {
    res.status(500).json({ error: error.message || 'Failed to fetch failed login attempt logs' });
  }
};

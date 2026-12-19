import { prisma } from './prisma';

export async function getUserLimits() {
  let settings = await prisma.systemSettings.findFirst();
  if (!settings) {
    settings = await prisma.systemSettings.create({
      data: { id: '1' },
    });
  }
  const maxAdmins = Math.max(1, Number(settings.maxAdmins) || 2);
  const maxTeachers = Math.max(1, Number(settings.maxTeachers) || 6);
  return {
    maxAdmins,
    maxTeachers,
    maxTotalUsers: maxAdmins + maxTeachers,
  };
}

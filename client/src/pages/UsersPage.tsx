import React, { useEffect, useState } from 'react';
import { Plus, Edit2, Trash2, Shield, User, Key, Mail, Eye, EyeOff, Sliders, Save, CheckCircle2 } from 'lucide-react';
import api from '../utils/api';
import { User as UserType } from '../types';
import { Navbar } from '../components/Navbar';
import { Modal } from '../components/Modal';

export const UsersPage: React.FC = () => {
  const [users, setUsers] = useState<any[]>([]);
  const [failedLogins, setFailedLogins] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [showPasswords, setShowPasswords] = useState<Record<string, boolean>>({});
  const [showModalPassword, setShowModalPassword] = useState(false);

  // User limits state
  const [maxAdmins, setMaxAdmins] = useState<number>(2);
  const [maxTeachers, setMaxTeachers] = useState<number>(6);
  const [savingLimits, setSavingLimits] = useState(false);
  const [limitsSavedMsg, setLimitsSavedMsg] = useState('');

  // Modal state
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<UserType | null>(null);
  const [formData, setFormData] = useState({
    name: '',
    email: '',
    password: '',
    role: 'ADMIN' as 'ADMIN' | 'TEACHER',
  });

  const fetchUsers = async () => {
    try {
      const [uRes, fRes, sRes] = await Promise.all([
        api.get('/users'),
        api.get('/users/failed-logins').catch(() => ({ data: [] })),
        api.get('/settings').catch(() => ({ data: null })),
      ]);
      setUsers(uRes.data);
      setFailedLogins(fRes.data);
      if (sRes.data) {
        setMaxAdmins(Math.max(1, Number(sRes.data.maxAdmins) || 2));
        setMaxTeachers(Math.max(1, Number(sRes.data.maxTeachers) || 6));
      }
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  const handleSaveLimits = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingLimits(true);
    setLimitsSavedMsg('');
    try {
      const res = await api.put('/settings', {
        maxAdmins: Math.max(1, Math.floor(Number(maxAdmins) || 1)),
        maxTeachers: Math.max(1, Math.floor(Number(maxTeachers) || 1)),
      });
      setMaxAdmins(Math.max(1, Number(res.data.maxAdmins) || 2));
      setMaxTeachers(Math.max(1, Number(res.data.maxTeachers) || 6));
      setLimitsSavedMsg('User limits updated successfully!');
      setTimeout(() => setLimitsSavedMsg(''), 3500);
    } catch (err: any) {
      alert(err.response?.data?.error || 'Failed to update user limits');
    } finally {
      setSavingLimits(false);
    }
  };

  const adminCount = users.filter((u) => u.role === 'ADMIN').length;
  const teacherUserCount = users.filter((u) => u.role === 'TEACHER').length;
  const totalLimit = maxAdmins + maxTeachers;

  useEffect(() => {
    fetchUsers();
  }, []);

  const handleOpenModal = (usr?: UserType) => {
    if (usr) {
      setEditingUser(usr);
      setFormData({
        name: usr.name,
        email: usr.email,
        password: '',
        role: usr.role,
      });
    } else {
      setEditingUser(null);
      setFormData({
        name: '',
        email: '',
        password: '',
        role: 'ADMIN',
      });
    }
    setIsModalOpen(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (editingUser) {
        await api.put(`/users/${editingUser.id}`, formData);
      } else {
        await api.post('/users', formData);
      }
      setIsModalOpen(false);
      fetchUsers();
    } catch (err: any) {
      alert(err.response?.data?.error || 'Failed to save user account');
    }
  };

  const handleDelete = async (id: string) => {
    if (!window.confirm('Are you sure you want to delete this user account?')) return;
    try {
      await api.delete(`/users/${id}`);
      fetchUsers();
    } catch (err: any) {
      alert(err.response?.data?.error || 'Failed to delete user account');
    }
  };

  return (
    <div className="flex-1 bg-surface-bg min-h-screen pb-12">
      <Navbar title="User & Security Management" subtitle="Manage Administrator & Teacher login accounts and passwords" />

      <main className="max-w-7xl mx-auto px-4 sm:px-6 pt-6 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-base sm:text-lg font-bold text-slate-900">System User Accounts ({users.length}/{totalLimit})</h2>
            <p className="text-xs text-slate-500">Admins have full access while Teachers can access their assigned subjects</p>
          </div>
          <button
            onClick={() => handleOpenModal()}
            className="w-full sm:w-auto px-4 py-2.5 rounded-xl bg-brand-600 hover:bg-brand-700 text-white font-bold text-xs shadow-md flex items-center justify-center gap-2 transition-colors"
          >
            <Plus className="w-4 h-4" />
            <span>Create New User Account</span>
          </button>
        </div>

        {/* Configurable Application User Limits Card */}
        <form onSubmit={handleSaveLimits} className="bg-white rounded-2xl p-5 border border-slate-200/80 shadow-xs space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-3">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-brand-50 text-brand-700 border border-brand-200 flex items-center justify-center">
                <Sliders className="w-4 h-4" />
              </div>
              <div>
                <h3 className="text-sm font-extrabold text-slate-900">Application User Limit Controls</h3>
                <p className="text-[11px] text-slate-500">
                  Increase or decrease the maximum allowed Super Admins and Teacher accounts across the app
                </p>
              </div>
            </div>

            <span className={`px-3 py-1 rounded-full text-[11px] font-extrabold border self-start sm:self-auto ${
              users.length >= totalLimit
                ? 'bg-rose-50 text-rose-700 border-rose-200'
                : 'bg-emerald-50 text-emerald-700 border-emerald-200'
            }`}>
              Total Used: {users.length} / {totalLimit}
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end">
            <div className="bg-slate-50/70 rounded-xl p-3.5 border border-slate-200/70 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <label className="font-bold text-slate-700 uppercase tracking-wider text-[10px]">
                  Max Super Admins
                </label>
                <span className={`font-extrabold ${adminCount >= maxAdmins ? 'text-rose-600' : 'text-purple-700'}`}>
                  {adminCount} / {maxAdmins} used
                </span>
              </div>
              <input
                type="number"
                min={1}
                max={1000}
                required
                value={maxAdmins}
                onChange={(e) => setMaxAdmins(Math.max(1, Number(e.target.value) || 1))}
                className="w-full px-3.5 py-2 rounded-xl border border-slate-200 bg-white text-sm font-extrabold text-slate-900 focus:border-brand-600 focus:outline-none"
              />
              {adminCount > maxAdmins && (
                <p className="text-[10px] text-amber-700 font-semibold">
                  Currently exceeds limit; new admins blocked until increased.
                </p>
              )}
            </div>

            <div className="bg-slate-50/70 rounded-xl p-3.5 border border-slate-200/70 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <label className="font-bold text-slate-700 uppercase tracking-wider text-[10px]">
                  Max Teachers / Usthads
                </label>
                <span className={`font-extrabold ${teacherUserCount >= maxTeachers ? 'text-rose-600' : 'text-teal-700'}`}>
                  {teacherUserCount} / {maxTeachers} used
                </span>
              </div>
              <input
                type="number"
                min={1}
                max={5000}
                required
                value={maxTeachers}
                onChange={(e) => setMaxTeachers(Math.max(1, Number(e.target.value) || 1))}
                className="w-full px-3.5 py-2 rounded-xl border border-slate-200 bg-white text-sm font-extrabold text-slate-900 focus:border-brand-600 focus:outline-none"
              />
              {teacherUserCount > maxTeachers && (
                <p className="text-[10px] text-amber-700 font-semibold">
                  Currently exceeds limit; new teachers blocked until increased.
                </p>
              )}
            </div>

            <div className="flex flex-col gap-2">
              {limitsSavedMsg && (
                <div className="text-[11px] font-bold text-emerald-700 flex items-center gap-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>{limitsSavedMsg}</span>
                </div>
              )}
              <button
                type="submit"
                disabled={savingLimits}
                className="w-full py-2.5 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs shadow-sm flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
              >
                <Save className="w-4 h-4" />
                <span>{savingLimits ? 'Saving Limits...' : 'Save User Limits'}</span>
              </button>
            </div>
          </div>
        </form>

        {loading ? (
          <div className="p-12 text-center text-slate-400 text-xs">Loading user accounts...</div>
        ) : (
          <>
            {/* Mobile Touch Cards View (Visible on phones md:hidden) */}
            <div className="grid grid-cols-1 gap-4 md:hidden">
              {users.map((usr) => (
                <div key={usr.id} className="bg-white rounded-2xl p-5 border border-slate-200/80 shadow-xs space-y-4">
                  <div className="flex items-start justify-between">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-xl bg-brand-50 border border-brand-200 text-brand-700 flex items-center justify-center font-bold text-sm">
                        <User className="w-5 h-5" />
                      </div>
                      <div>
                        <h3 className="text-sm font-extrabold text-slate-900">{usr.name}</h3>
                        <p className="text-xs text-brand-700 font-semibold mt-0.5">{usr.email}</p>
                      </div>
                    </div>

                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold uppercase ${
                        usr.role === 'ADMIN'
                          ? 'bg-purple-100 text-purple-800 border border-purple-200'
                          : 'bg-teal-100 text-teal-800 border border-teal-200'
                      }`}
                    >
                      {usr.role}
                    </span>
                  </div>

                  <div className="pt-3 border-t border-slate-100 flex items-center justify-end gap-2">
                    <button
                      onClick={() => handleOpenModal(usr)}
                      className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold flex items-center gap-1.5 border border-slate-200"
                    >
                      <Edit2 className="w-3.5 h-3.5 text-brand-600" />
                      <span>Edit Account</span>
                    </button>
                    <button
                      onClick={() => handleDelete(usr.id)}
                      className="px-3 py-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-bold flex items-center gap-1.5 border border-rose-200"
                    >
                      <Trash2 className="w-3.5 h-3.5 text-rose-600" />
                      <span>Delete</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {/* Desktop Table View */}
            <div className="hidden md:block bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider font-semibold border-b border-slate-100">
                  <tr>
                    <th className="px-6 py-3.5">Name</th>
                    <th className="px-6 py-3.5">Email / User ID</th>
                    <th className="px-6 py-3.5">Password</th>
                    <th className="px-6 py-3.5">Role</th>
                    <th className="px-6 py-3.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-medium text-slate-700">
                  {users.map((usr) => {
                    const isVisible = showPasswords[usr.id];
                    const displayPass = usr.plainPassword || (usr.role === 'ADMIN' ? 'Admin@123456' : '••••••••');

                    return (
                      <tr key={usr.id} className="hover:bg-slate-50/80 transition-colors">
                        <td className="px-6 py-4 font-bold text-slate-900">{usr.name}</td>
                        <td className="px-6 py-4 font-semibold text-brand-700">{usr.email}</td>
                        <td className="px-6 py-4 font-mono text-slate-800">
                          <div className="flex items-center gap-2">
                            <span>{isVisible ? displayPass : '••••••••'}</span>
                            <button
                              type="button"
                              onClick={() => setShowPasswords({ ...showPasswords, [usr.id]: !isVisible })}
                              className="text-slate-400 hover:text-slate-700"
                              title="Toggle password view"
                            >
                              {isVisible ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                            </button>
                          </div>
                        </td>
                        <td className="px-6 py-4">
                          <span
                            className={`px-2.5 py-1 rounded-full text-[10px] font-extrabold uppercase ${
                              usr.role === 'ADMIN'
                                ? 'bg-purple-100 text-purple-800 border border-purple-200'
                                : 'bg-teal-100 text-teal-800 border border-teal-200'
                            }`}
                          >
                            {usr.role}
                          </span>
                        </td>
                        <td className="px-6 py-4 text-right">
                          <div className="flex items-center justify-end gap-2">
                            <button
                              onClick={() => handleOpenModal(usr)}
                              className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold flex items-center gap-1.5 border border-slate-200"
                            >
                              <Edit2 className="w-3.5 h-3.5 text-brand-600" />
                              <span>Edit</span>
                            </button>
                            <button
                              onClick={() => handleDelete(usr.id)}
                              className="px-3 py-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-bold flex items-center gap-1.5 border border-rose-200"
                            >
                              <Trash2 className="w-3.5 h-3.5 text-rose-600" />
                              <span>Delete</span>
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Failed Force-Login Attempt Inspector (Shows passwords used during invalid login attempts) */}
            <div className="bg-white rounded-2xl p-6 border border-rose-200 shadow-xs space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-base font-extrabold text-slate-900 flex items-center gap-2">
                    <Shield className="w-5 h-5 text-rose-600" />
                    <span>Failed & Force-Login Attempts Log ({failedLogins.length})</span>
                  </h3>
                  <p className="text-xs text-slate-500">
                    Displays passwords typed during failed or force login attempts (e.g. 3+ attempts)
                  </p>
                </div>
              </div>

              {failedLogins.length > 0 ? (
                <div className="overflow-x-auto rounded-xl border border-slate-200">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-rose-50 text-rose-900 font-bold uppercase text-[10px]">
                      <tr>
                        <th className="px-4 py-3">Timestamp</th>
                        <th className="px-4 py-3">Attempted Email / ID</th>
                        <th className="px-4 py-3">Attempted Password Typed</th>
                        <th className="px-4 py-3">IP Address</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 font-medium">
                      {failedLogins.map((fl) => (
                        <tr key={fl.id} className="hover:bg-slate-50">
                          <td className="px-4 py-3 text-slate-500 font-semibold">
                            {new Date(fl.createdAt).toLocaleString()}
                          </td>
                          <td className="px-4 py-3 font-bold text-rose-700">{fl.email}</td>
                          <td className="px-4 py-3 font-mono font-bold text-slate-900 bg-rose-50/50">
                            {fl.attemptedPassword}
                          </td>
                          <td className="px-4 py-3 text-slate-400 font-mono text-[11px]">
                            {fl.ipAddress || 'Unknown'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="p-6 text-center text-slate-400 text-xs font-semibold bg-slate-50 rounded-xl border border-dashed border-slate-200">
                  No failed login or force-login attempts recorded yet.
                </div>
              )}
            </div>
          </>
        )}
      </main>

      {/* Add / Edit User Modal */}
      <Modal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        title={editingUser ? 'Edit User Account' : 'Create User Account'}
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-2">
              Full Name
            </label>
            <input
              type="text"
              required
              placeholder="e.g. System Administrator"
              value={formData.name}
              onChange={(e) => setFormData({ ...formData, name: e.target.value })}
              className="w-full px-4 py-2.5 rounded-xl border border-slate-200 bg-slate-50/50 text-sm focus:border-brand-600 focus:bg-white focus:outline-none font-bold"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-2">
              Email / User ID (Login Handle)
            </label>
            <input
              type="email"
              required
              placeholder="e.g. admin@college.edu"
              value={formData.email}
              onChange={(e) => setFormData({ ...formData, email: e.target.value })}
              className="w-full px-4 py-2.5 rounded-xl border border-slate-200 bg-slate-50/50 text-sm focus:border-brand-600 focus:bg-white focus:outline-none font-bold"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-2">
              Password {editingUser ? '(Leave blank to keep current password)' : ''}
            </label>
            <div className="relative">
              <input
                type={showModalPassword ? 'text' : 'password'}
                required={!editingUser}
                placeholder="••••••••"
                value={formData.password}
                onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                className="w-full pl-4 pr-10 py-2.5 rounded-xl border border-slate-200 bg-slate-50/50 text-sm focus:border-brand-600 focus:bg-white focus:outline-none font-bold"
              />
              <button
                type="button"
                onClick={() => setShowModalPassword(!showModalPassword)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 focus:outline-none p-1"
                title={showModalPassword ? 'Hide password' : 'Show password'}
              >
                {showModalPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-2">
              User Role
            </label>
            <select
              value={formData.role}
              onChange={(e) => setFormData({ ...formData, role: e.target.value as 'ADMIN' | 'TEACHER' })}
              className="w-full px-4 py-2.5 rounded-xl border border-slate-200 bg-slate-50/50 text-sm focus:border-brand-600 focus:bg-white focus:outline-none font-bold"
            >
              <option value="ADMIN">ADMIN (Full Control)</option>
              <option value="TEACHER">TEACHER (Assigned Subjects Only)</option>
            </select>
          </div>

          <div className="pt-4 flex justify-end gap-3">
            <button
              type="button"
              onClick={() => setIsModalOpen(false)}
              className="px-4 py-2 rounded-xl text-slate-600 text-xs font-bold hover:bg-slate-100"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-5 py-2 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-xs font-bold shadow-md"
            >
              {editingUser ? 'Update Account' : 'Create Account'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
};

import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import api, { clearApiCache } from '../utils/api';
import { AcademicYear, AcademicMonth } from '../types';
import {
  DEFAULT_TIMEZONE,
  MONTH_NAMES,
  getCurrentYearMonth,
  getTodayDateString,
} from '../utils/date';

interface AcademicContextType {
  academicYears: AcademicYear[];
  academicMonths: AcademicMonth[];
  selectedYearId: string;
  selectedMonthId: string;
  selectedDate: string;
  todayDate: string;
  timezone: string;
  setSelectedYearId: (id: string) => void;
  setSelectedMonthId: (id: string) => void;
  setSelectedDate: (date: string) => void;
  resetToToday: () => void;
  refreshAcademicData: () => Promise<void>;
}

const DATE_STORAGE_KEY = 'shc_selected_date';
const DATE_STAMP_KEY = 'shc_selected_date_day';
const MONTH_STORAGE_KEY = 'shc_selected_month_id';
const MONTH_STAMP_KEY = 'shc_selected_month_day';
const YEAR_STORAGE_KEY = 'shc_selected_year_id';

function readInitialDate(tz: string): string {
  const today = getTodayDateString(tz);
  const storedDate = localStorage.getItem(DATE_STORAGE_KEY);
  const storedStamp = localStorage.getItem(DATE_STAMP_KEY);
  // Only honor a manually chosen date if it was picked TODAY; otherwise auto-update to today
  if (storedDate && storedStamp === today && /^\d{4}-\d{2}-\d{2}$/.test(storedDate)) {
    return storedDate;
  }
  localStorage.setItem(DATE_STORAGE_KEY, today);
  localStorage.setItem(DATE_STAMP_KEY, today);
  return today;
}

const AcademicContext = createContext<AcademicContextType | undefined>(undefined);

export const AcademicProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [timezone, setTimezone] = useState<string>(DEFAULT_TIMEZONE);
  const [academicYears, setAcademicYears] = useState<AcademicYear[]>([]);
  const [academicMonths, setAcademicMonths] = useState<AcademicMonth[]>([]);

  const [selectedYearId, setSelectedYearIdState] = useState<string>(() => {
    return localStorage.getItem(YEAR_STORAGE_KEY) || '';
  });

  const [selectedMonthId, setSelectedMonthIdState] = useState<string>(() => {
    const today = getTodayDateString(DEFAULT_TIMEZONE);
    return localStorage.getItem(MONTH_STAMP_KEY) === today
      ? localStorage.getItem(MONTH_STORAGE_KEY) || ''
      : '';
  });

  const [todayDate, setTodayDate] = useState<string>(() => getTodayDateString(DEFAULT_TIMEZONE));
  const [selectedDate, setSelectedDateState] = useState<string>(() => readInitialDate(DEFAULT_TIMEZONE));

  const timezoneRef = useRef(timezone);
  timezoneRef.current = timezone;
  const lastTodayRef = useRef(todayDate);
  lastTodayRef.current = todayDate;
  const academicMonthsRef = useRef(academicMonths);
  academicMonthsRef.current = academicMonths;
  const academicYearsRef = useRef(academicYears);
  academicYearsRef.current = academicYears;

  // Match month ID to a YYYY-MM-DD date string
  const findMonthForDate = useCallback((dateStr: string, monthsList: AcademicMonth[]) => {
    if (!dateStr || monthsList.length === 0) return null;
    const parts = dateStr.split('-');
    if (parts.length < 2) return null;
    const y = Number(parts[0]);
    const mIdx = Number(parts[1]) - 1;
    const targetMonthName = MONTH_NAMES[mIdx];
    return (
      monthsList.find(
        (m) => m.year === y && m.monthName.toLowerCase() === targetMonthName
      ) || null
    );
  }, []);

  const syncMonthFromDate = useCallback(
    (dateStr: string, monthsList: AcademicMonth[], stampDay: string) => {
      if (!dateStr || monthsList.length === 0) return;
      const match = findMonthForDate(dateStr, monthsList) || monthsList[0];
      if (match) {
        setSelectedMonthIdState(match.id);
        localStorage.setItem(MONTH_STORAGE_KEY, match.id);
        localStorage.setItem(MONTH_STAMP_KEY, stampDay);
      }
    },
    [findMonthForDate]
  );

  const resetToToday = useCallback(() => {
    const tz = timezoneRef.current;
    const nowToday = getTodayDateString(tz);
    setTodayDate(nowToday);
    lastTodayRef.current = nowToday;
    setSelectedDateState(nowToday);
    localStorage.setItem(DATE_STORAGE_KEY, nowToday);
    localStorage.setItem(DATE_STAMP_KEY, nowToday);

    const months = academicMonthsRef.current;
    if (months.length > 0) {
      const match = findMonthForDate(nowToday, months);
      if (match) {
        setSelectedMonthIdState(match.id);
        localStorage.setItem(MONTH_STORAGE_KEY, match.id);
        localStorage.setItem(MONTH_STAMP_KEY, nowToday);
        if (match.academicYearId) {
          setSelectedYearIdState(match.academicYearId);
          localStorage.setItem(YEAR_STORAGE_KEY, match.academicYearId);
        }
      }
    }
  }, [findMonthForDate]);

  const setSelectedYearId = (id: string) => {
    setSelectedYearIdState(id);
    localStorage.setItem(YEAR_STORAGE_KEY, id);

    const tz = timezoneRef.current;
    const nowToday = getTodayDateString(tz);
    const monthsForYear = academicMonths.filter((m) => m.academicYearId === id);
    if (monthsForYear.length > 0) {
      const { year, monthName } = getCurrentYearMonth(tz);
      const match = monthsForYear.find(
        (m) => m.year === year && m.monthName.toLowerCase() === monthName
      );
      const chosen = match || monthsForYear[0];
      setSelectedMonthIdState(chosen.id);
      localStorage.setItem(MONTH_STORAGE_KEY, chosen.id);
      localStorage.setItem(MONTH_STAMP_KEY, nowToday);
    }
  };

  const setSelectedMonthId = (id: string) => {
    const tz = timezoneRef.current;
    const nowToday = getTodayDateString(tz);
    setSelectedMonthIdState(id);
    localStorage.setItem(MONTH_STORAGE_KEY, id);
    localStorage.setItem(MONTH_STAMP_KEY, nowToday);
    // Intentionally do NOT overwrite selectedDate to YYYY-MM-01 so Mark Attendance / Daily Attendance
    // always stay on the real current day unless the user explicitly changes the Date picker.
  };

  const setSelectedDate = (date: string) => {
    const tz = timezoneRef.current;
    const nowToday = getTodayDateString(tz);
    const safeDate = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : nowToday;
    setSelectedDateState(safeDate);
    localStorage.setItem(DATE_STORAGE_KEY, safeDate);
    localStorage.setItem(DATE_STAMP_KEY, nowToday);
    syncMonthFromDate(safeDate, academicMonths, nowToday);
  };

  const refreshAcademicData = useCallback(async () => {
    const hasToken = Boolean(localStorage.getItem('token'));
    try {
      let activeTz = timezoneRef.current;

      if (hasToken) {
        const [yrRes, mRes, settingsRes] = await Promise.all([
          api.get('/academic-years').catch(() => ({ data: [] })),
          api.get('/academic-months').catch(() => ({ data: [] })),
          api.get('/settings').catch(() => ({ data: null })),
        ]);

        if (settingsRes?.data?.timezone) {
          activeTz = settingsRes.data.timezone;
          setTimezone(activeTz);
          timezoneRef.current = activeTz;
        }

        const nowToday = getTodayDateString(activeTz);
        setTodayDate(nowToday);
        lastTodayRef.current = nowToday;

        const yrs = Array.isArray(yrRes.data) ? yrRes.data : [];
        const mths = Array.isArray(mRes.data) ? mRes.data : [];

        setAcademicYears(yrs);
        setAcademicMonths(mths);

        // Always verify selected date hasn't gone stale from a previous day
        const currentDate = readInitialDate(activeTz);
        setSelectedDateState(currentDate);

        let validYear = yrs.find((y: AcademicYear) => y.id === selectedYearId);
        if (!validYear && yrs.length > 0) {
          validYear = yrs.find((y: AcademicYear) => y.isCurrent) || yrs[0];
          setSelectedYearIdState(validYear.id);
          localStorage.setItem(YEAR_STORAGE_KEY, validYear.id);
        }

        if (mths.length > 0) {
          const storedMonthId = localStorage.getItem(MONTH_STORAGE_KEY);
          const storedMonthStamp = localStorage.getItem(MONTH_STAMP_KEY);
          const hasFreshMonth =
            storedMonthStamp === nowToday &&
            storedMonthId &&
            mths.some((m: AcademicMonth) => m.id === storedMonthId);

          if (hasFreshMonth) {
            setSelectedMonthIdState(storedMonthId!);
          } else {
            syncMonthFromDate(currentDate, mths, nowToday);
          }
        }
      } else {
        // Fallback for public visitors
        const mRes = await api.get('/public/academic-months').catch(() => ({ data: [] }));
        const mths = Array.isArray(mRes.data) ? mRes.data : [];
        setAcademicMonths(mths);
        const nowToday = getTodayDateString(activeTz);
        setTodayDate(nowToday);
        lastTodayRef.current = nowToday;
        const currentDate = readInitialDate(activeTz);
        setSelectedDateState(currentDate);
        if (mths.length > 0) {
          syncMonthFromDate(currentDate, mths, nowToday);
        }
      }
    } catch (err) {
      console.error('Failed to load academic context data:', err);
    }
  }, [selectedYearId, syncMonthFromDate]);

  useEffect(() => {
    refreshAcademicData();
  }, []);

  // Automatically roll dates/months forward at midnight or when tab/PWA wakes up on a new day
  useEffect(() => {
    const checkDateRollover = () => {
      const tz = timezoneRef.current;
      const nowToday = getTodayDateString(tz);
      if (nowToday !== lastTodayRef.current) {
        clearApiCache();
        setTodayDate(nowToday);
        lastTodayRef.current = nowToday;
        setSelectedDateState(nowToday);
        localStorage.setItem(DATE_STORAGE_KEY, nowToday);
        localStorage.setItem(DATE_STAMP_KEY, nowToday);

        const mths = academicMonthsRef.current;
        if (mths.length > 0) {
          const match = findMonthForDate(nowToday, mths);
          if (match) {
            setSelectedMonthIdState(match.id);
            localStorage.setItem(MONTH_STORAGE_KEY, match.id);
            localStorage.setItem(MONTH_STAMP_KEY, nowToday);
            if (match.academicYearId) {
              const yrs = academicYearsRef.current;
              const matchedYear = yrs.find((y) => y.id === match.academicYearId);
              if (matchedYear) {
                setSelectedYearIdState(matchedYear.id);
                localStorage.setItem(YEAR_STORAGE_KEY, matchedYear.id);
              }
            }
          }
        }
      }
    };

    const interval = window.setInterval(checkDateRollover, 30_000);
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        checkDateRollover();
      }
    };
    window.addEventListener('focus', checkDateRollover);
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', checkDateRollover);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [findMonthForDate]);

  return (
    <AcademicContext.Provider
      value={{
        academicYears,
        academicMonths,
        selectedYearId,
        selectedMonthId,
        selectedDate,
        todayDate,
        timezone,
        setSelectedYearId,
        setSelectedMonthId,
        setSelectedDate,
        resetToToday,
        refreshAcademicData,
      }}
    >
      {children}
    </AcademicContext.Provider>
  );
};

export const useAcademic = () => {
  const context = useContext(AcademicContext);
  if (!context) {
    throw new Error('useAcademic must be used within an AcademicProvider');
  }
  return context;
};

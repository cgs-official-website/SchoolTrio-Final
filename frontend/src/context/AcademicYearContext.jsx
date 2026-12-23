import React, { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react';
import { useAuth } from './AuthContext';
import { listAcademicYears } from '../api/academicYears';
import {
  setSelectedAcademicYear,
  readStoredAcademicYear,
  writeStoredAcademicYear
} from '../utils/academicYearHeader';
import { notifyDataChanged } from '../utils/liveData';
import { useLiveDataRefresh } from '../hooks/useLiveDataRefresh';

const AcademicYearContext = createContext(null);

export const useAcademicYear = () => useContext(AcademicYearContext) || { years: [], selected: null, current: null };

export function AcademicYearProvider({ children }) {
  const { userProfile } = useAuth();
  const schoolId = userProfile?.schoolId;
  const [years, setYears] = useState([]);
  const [selectedId, setSelectedId] = useState(null);

  const applyYearList = useCallback((list, activeSchoolId) => {
    const rows = Array.isArray(list) ? list : [];
    const storedId = readStoredAcademicYear(activeSchoolId);
    const matched = storedId ? rows.find((y) => y.id === storedId) : null;
    if (matched) {
      setSelectedAcademicYear(!matched.isCurrent ? matched.id : null);
      setSelectedId(matched.id);
    } else {
      if (storedId && rows.length > 0) writeStoredAcademicYear(activeSchoolId, null);
      setSelectedAcademicYear(null);
      setSelectedId(null);
    }
    setYears(rows);
  }, []);

  useEffect(() => {
    setSelectedAcademicYear(null);
    setSelectedId(null);
    if (!schoolId) { setYears([]); return; }
    let alive = true;
    listAcademicYears()
      .then((res) => { if (alive) applyYearList(res?.data || [], schoolId); })
      .catch(() => { if (alive) setYears([]); });
    return () => { alive = false; };
  }, [schoolId, applyYearList]);
  
  const reloadYears = useCallback(() => {
    if (!schoolId) return;
    listAcademicYears().then((res) => applyYearList(res?.data || [], schoolId)).catch(() => {});
  }, [schoolId, applyYearList]);
  useLiveDataRefresh(reloadYears, [reloadYears], ['academic_years']);

  const current = years.find((y) => y.isCurrent) || null;
  const selected = years.find((y) => y.id === selectedId) || current;

  const selectYear = useCallback((id) => {
    const next = years.find((y) => y.id === id);
    const headerId = next && !next.isCurrent ? next.id : null;
    setSelectedAcademicYear(headerId);
    writeStoredAcademicYear(schoolId, headerId);
    setSelectedId(next ? next.id : null);
    notifyDataChanged('all');
  }, [years, schoolId]);

  const value = useMemo(
    () => ({ years, current, selected, selectYear }),
    [years, current, selected, selectYear]
  );
  return <AcademicYearContext.Provider value={value}>{children}</AcademicYearContext.Provider>;
}
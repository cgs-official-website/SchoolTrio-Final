import React, { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react';
import { useAuth } from './AuthContext';
import { listAcademicYears } from '../api/academicYears';
import { setSelectedAcademicYear } from '../utils/academicYearHeader';
import { notifyDataChanged } from '../utils/liveData';
import { useLiveDataRefresh } from '../hooks/useLiveDataRefresh';

const AcademicYearContext = createContext(null);

export const useAcademicYear = () => useContext(AcademicYearContext) || { years: [], selected: null, current: null };

export function AcademicYearProvider({ children }) {
  const { userProfile } = useAuth();
  const schoolId = userProfile?.schoolId;
  const [years, setYears] = useState([]);
  const [selectedId, setSelectedId] = useState(null);

  useEffect(() => {
    setSelectedAcademicYear(null);
    setSelectedId(null);
    if (!schoolId) { setYears([]); return; }
    let alive = true;
    listAcademicYears()
      .then((res) => { if (alive) setYears(res?.data || []); })
      .catch(() => { if (alive) setYears([]); });
    return () => { alive = false; };
  }, [schoolId]);
  
  const reloadYears = useCallback(() => {
    if (!schoolId) return;
    listAcademicYears().then((res) => setYears(res?.data || [])).catch(() => {});
  }, [schoolId]);
  useLiveDataRefresh(reloadYears, [reloadYears], ['academic_years']);

  const current = years.find((y) => y.isCurrent) || null;
  const selected = years.find((y) => y.id === selectedId) || current;

  const selectYear = useCallback((id) => {
    const next = years.find((y) => y.id === id);
    setSelectedAcademicYear(next && !next.isCurrent ? next.id : null);
    setSelectedId(next ? next.id : null);
    notifyDataChanged('all');
  }, [years]);

  const value = useMemo(
    () => ({ years, current, selected, selectYear }),
    [years, current, selected, selectYear]
  );
  return <AcademicYearContext.Provider value={value}>{children}</AcademicYearContext.Provider>;
}
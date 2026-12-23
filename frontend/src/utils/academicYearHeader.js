let selected = null;
const STORAGE_PREFIX = 'zuna_academic_year_';

export const getSelectedAcademicYear = () => selected;

export const setSelectedAcademicYear = (id) => {
  selected = id || null;
};

export const readStoredAcademicYear = (schoolId) => {
  if (!schoolId || typeof window === 'undefined' || !window.sessionStorage) return null;
  try {
    return window.sessionStorage.getItem(`${STORAGE_PREFIX}${schoolId}`) || null;
  } catch {
    return null;
  }
};

export const writeStoredAcademicYear = (schoolId, id) => {
  if (!schoolId || typeof window === 'undefined' || !window.sessionStorage) return;
  try {
    const key = `${STORAGE_PREFIX}${schoolId}`;
    if (id) {
      window.sessionStorage.setItem(key, id);
    } else {
      window.sessionStorage.removeItem(key);
    }
  } catch {
    // Ignore storage quota/security errors
  }
};
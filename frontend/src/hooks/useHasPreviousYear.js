import { useAcademicYear } from '../context/AcademicYearContext';

/**
 * True when an academic year exists before the selected one (by start date).
 * The school's first year has no "previous year", so those options stay hidden.
 */
export function useHasPreviousYear() {
    const { years = [], selected } = useAcademicYear() || {};
    if (!selected?.startDate) return false;
    return years.some(
        (y) => y.id !== selected.id && y.startDate && String(y.startDate) < String(selected.startDate)
    );
}

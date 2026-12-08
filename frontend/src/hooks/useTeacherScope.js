import { useState, useEffect, useMemo, useCallback } from 'react';
import { useAuth } from '../context/AuthContext';
import { listMyClasses } from '../api/classes';
import { flattenClassesWithSections } from '../utils/classSorting';

/**
 * Resolves the class + SECTION a teacher works with.
 *
 * Asks the backend for only the sections the teacher is CLASS TEACHER of
 * (GET /classes/my-classes?classTeacherOnly=true) so that the class teacher of V-B
 * never sees V-A students, and every teacher page (Class Dashboard, Attendance,
 * Grades & Exams, Performance...) uses the same class/section.
 *
 * @param {{ includeSubjectClasses?: boolean }} [options] - true => also return subject-only classes (view-only)
 * @returns {{
 *   loading: boolean,
 *   units: Array,          // selectable class-section units (usually exactly one)
 *   unit: Object|null,     // currently selected unit
 *   classId: string|null,
 *   sectionId: string|null,
 *   label: string,         // e.g. "V - Section B"
 *   isClassTeacher: boolean|null, // true = class in-charge of the selected unit, false = subject teacher only,
 *                                 // null = unknown (e.g. admin-panel roles) -> caller falls back to RBAC
 *   isViewOnly: boolean,   // true when the teacher is only a SUBJECT teacher for the selected unit
 *   setUnitKey: (key: string) => void
 * }}
 */
export function useTeacherScope({ includeSubjectClasses = false } = {}) {
    const { userProfile } = useAuth();
    const schoolId = userProfile?.schoolId;
    const [classes, setClasses] = useState([]);
    const [loading, setLoading] = useState(true);
    const [selectedKey, setSelectedKey] = useState(null);

    useEffect(() => {
        if (!schoolId) return undefined;
        let active = true;
        setLoading(true);
        // includeSubjectClasses: also list the classes the teacher only teaches (view-only), e.g. Attendance
        listMyClasses(includeSubjectClasses ? {} : { classTeacherOnly: true })
            .then((res) => {
                if (!active) return;
                setClasses(Array.isArray(res?.data) ? res.data : (Array.isArray(res) ? res : []));
            })
            .catch((err) => {
                console.error('[useTeacherScope] Failed to load assigned classes:', err);
                if (active) setClasses([]);
            })
            .finally(() => active && setLoading(false));
        return () => { active = false; };
    }, [schoolId, includeSubjectClasses]);

    const units = useMemo(() => flattenClassesWithSections(classes), [classes]);

    const unit = useMemo(() => {
        if (units.length === 0) return null;
        return units.find((u) => u.key === selectedKey)
            || units.find((u) => u.rawSection?.isClassTeacher || u.rawClass?.isClassTeacher)
            || units[0];
    }, [units, selectedKey]);

    const setUnitKey = useCallback((key) => setSelectedKey(key), []);

    // Fallback to the legacy profile class when the teacher has no section-based assignment
    const classId = unit?.classId || userProfile?.assignedClassId || null;
    const sectionId = unit?.sectionId || null;

    // Backend flags (GET /classes/my-classes): section.canMarkAttendance / class.canMarkAttendance.
    // Subject-only teachers get `false`; admin-panel roles get no flag (undefined) and are unaffected.
    const markFlag = unit
        ? (unit.rawSection
            ? (typeof unit.rawSection.canMarkAttendance === 'boolean' ? unit.rawSection.canMarkAttendance : unit.rawClass?.canMarkAttendance)
            : unit.rawClass?.canMarkAttendance)
        : undefined;
    const classTeacherFlag = unit
        ? (unit.rawSection
            ? (typeof unit.rawSection.isClassTeacher === 'boolean' ? unit.rawSection.isClassTeacher : unit.rawClass?.isClassTeacher)
            : unit.rawClass?.isClassTeacher)
        : undefined;
    const isViewOnly = markFlag === false;
    const isClassTeacher = typeof classTeacherFlag === 'boolean' ? classTeacherFlag : null;

    return {
        loading,
        units,
        unit,
        classId,
        sectionId,
        label: unit?.label || '',
        isClassTeacher,
        isViewOnly,
        setUnitKey
    };
}

export default useTeacherScope;

import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useAuth } from '../../context/AuthContext';
import {
  listClasses,
  createClass,
  updateClass,
  deleteClass,
  createSection,
  updateSection,
  deleteSection,
  listClassCategories,
  createClassCategory,
  deleteClassCategory,
  bulkImportClasses,
  getClassYearSetup,
  carryForwardClasses,
  completeClassYearSetup
} from '../../api/classes';
import { listStaff } from '../../api/staff';
import { useAcademicYear } from '../../context/AcademicYearContext';
import AcademicYearSetupPanel from '../../components/AcademicYearSetupPanel';
import {
  LuBookOpen as BookOpen,
  LuPlus as Plus,
  LuTrash2 as Trash2,
  LuUsers as Users,
  LuPencil as Pencil,
  LuTags,
  LuFilter,
  LuX,
  LuFileDown,
  LuUpload,
  LuDownload,
  LuGraduationCap,
  LuSparkles
} from 'react-icons/lu';
import * as XLSX from 'xlsx';
import { TableSkeleton } from '../../components/Skeleton';
import toast from 'react-hot-toast';
import ConfirmModal from '../../components/ConfirmModal';
import usePermissions from '../../hooks/usePermissions';
import { sortClassesAscending, getSectionName } from '../../utils/classSorting';
import { notifyDataChanged } from '../../utils/liveData';
import { useLiveDataRefresh } from '../../hooks/useLiveDataRefresh';

const EMPTY_FORM_DATA = { name: '', section: '', categoryId: '', classTeacherIds: [], classTeacherId: '' };

export function areTeacherIdListsEqual(listA = [], listB = []) {
  const normA = Array.from(new Set((listA || []).filter(Boolean))).sort();
  const normB = Array.from(new Set((listB || []).filter(Boolean))).sort();
  if (normA.length !== normB.length) return false;
  return normA.every((id, idx) => id === normB[idx]);
}

export function buildClassEditFormData(cls) {
  const teacherIds = Array.isArray(cls?.classTeacherIds) && cls.classTeacherIds.length > 0
    ? Array.from(new Set(cls.classTeacherIds.filter(Boolean)))
    : (cls?.classTeacherId ? [cls.classTeacherId] : []);
  return {
    name: cls?.name || '',
    section: cls?.section || '',
    categoryId: cls?.categoryId || '',
    classTeacherIds: teacherIds,
    classTeacherId: teacherIds[0] || ''
  };
}

export function buildUpdateClassPayload(editingItem, formData) {
  const normalizedName = (formData?.name || '').trim();
  const selectedTeacherIds = Array.isArray(formData?.classTeacherIds)
    ? Array.from(new Set(formData.classTeacherIds.filter(Boolean)))
    : (formData?.classTeacherId ? [formData.classTeacherId] : []);

  const initialTeacherIds = Array.isArray(editingItem?.classTeacherIds) && editingItem.classTeacherIds.length > 0
    ? editingItem.classTeacherIds
    : (editingItem?.classTeacherId ? [editingItem.classTeacherId] : []);

  const payload = {
    name: normalizedName,
    categoryId: formData?.categoryId || null
  };

  if (!areTeacherIdListsEqual(initialTeacherIds, selectedTeacherIds)) {
    if (editingItem?.sectionId) {
      payload.sectionId = editingItem.sectionId;
      payload.classTeacherIds = selectedTeacherIds;
    } else {
      payload.classTeacherId = selectedTeacherIds[0] || null;
    }
  }

  return payload;
}

export default function ClassManagement() {
  const { userProfile } = useAuth();
  const { selected: selectedYear } = useAcademicYear();
  const { canCreate, canEdit, canDelete } = usePermissions();
  const roleVal = String(userProfile?.role || userProfile?.systemRole || '').toLowerCase();
  const isAdminUser = ['admin', 'superadmin', 'school_admin', 'super_admin'].includes(roleVal);
  const hasCreatePermission = isAdminUser || canCreate('classes');
  const hasEditPermission = isAdminUser || canEdit('classes');
  const hasDeletePermission = isAdminUser || canDelete('classes');

  const [rawClasses, setRawClasses] = useState([]);
  const [categories, setCategories] = useState([]);
  const [teachersList, setTeachersList] = useState([]);
  const [yearSetup, setYearSetup] = useState(null);
  const [setupAcademicYear, setSetupAcademicYear] = useState(null);
  const [showPendingOnly, setShowPendingOnly] = useState(false);
  const [busySetupAction, setBusySetupAction] = useState('');
  const [loading, setLoading] = useState(true);

  const isReadOnly = Boolean(yearSetup?.isReadOnly || selectedYear?.status === 'CLOSED');
  const effectiveCanCreate = hasCreatePermission && !isReadOnly;
  const effectiveCanEdit = hasEditPermission && !isReadOnly;
  const effectiveCanDelete = hasDeletePermission && !isReadOnly;

  // Form State
  const formRef = useRef(null);
  const firstInputRef = useRef(null);
  const [showForm, setShowForm] = useState(false);
  const [formData, setFormData] = useState(EMPTY_FORM_DATA);
  const [saving, setSaving] = useState(false);
  const [editingItem, setEditingItem] = useState(null);
  const [confirmModalState, setConfirmModalState] = useState({ isOpen: false, item: null });

  // Filters State
  const [filters, setFilters] = useState({ categoryId: 'All', className: 'All', section: 'All' });

  // Category Modal State
  const [showCategoryModal, setShowCategoryModal] = useState(false);
  const [newCategoryName, setNewCategoryName] = useState('');

  // Bulk Import State
  const [showImportModal, setShowImportModal] = useState(false);
  const [importFile, setImportFile] = useState(null);
  const [importing, setImporting] = useState(false);

  const fetchData = useCallback(async (opts = {}) => {
    try {
      if (!opts?.silent) {
        setLoading(true);
      }
      const [classesRes, categoriesRes, staffRes, setupRes] = await Promise.all([
        listClasses({ limit: 100 }),
        listClassCategories(),
        listStaff({ staffType: 'teaching', limit: 100 }).catch(() => null),
        getClassYearSetup().catch(() => null)
      ]);

      const classList = Array.isArray(classesRes?.data) ? classesRes.data : [];
      const catList = Array.isArray(categoriesRes?.data) ? categoriesRes.data : [];
      const staffList = Array.isArray(staffRes?.staff) ? staffRes.staff : (Array.isArray(staffRes?.data) ? staffRes.data : []);
      const setupPayload = setupRes?.data || null;

      setRawClasses(classList);
      setCategories(catList);
      setTeachersList(staffList);
      setYearSetup(setupPayload?.setup || null);
      setSetupAcademicYear(setupPayload?.academicYear || selectedYear || null);
    } catch (error) {
      console.error("Error fetching class management data:", error);
      toast.error(error.response?.data?.message || "Failed to load classes and categories");
    } finally {
      if (!opts?.silent) {
        setLoading(false);
      }
    }
  }, [selectedYear]);

  useEffect(() => {
    setRawClasses([]);
    setYearSetup(null);
    setShowForm(false);
    setEditingItem(null);
    setFormData({ name: '', section: '', categoryId: '', classTeacherIds: [], suggestedTeachers: [], suggestedTeacherIds: [] });
    setFilters({ categoryId: 'All', className: 'All', section: 'All' });
    setShowPendingOnly(false);
    fetchData();
  }, [selectedYear?.id, fetchData]);

  const handleLiveRefresh = useCallback(() => {
    fetchData({ silent: true });
  }, [fetchData]);

  useLiveDataRefresh(handleLiveRefresh, [handleLiveRefresh], ['classes', 'staff', 'students', 'academic_years']);

  // Flatten hierarchical Class -> Section models for card and grid display
  const flattenedClasses = useMemo(() => {
    const list = [];
    rawClasses.forEach(c => {
      if (Array.isArray(c.sections) && c.sections.length > 0) {
        c.sections.forEach(sec => {
          const secTeachers = Array.isArray(sec.classTeachers) && sec.classTeachers.length > 0
            ? sec.classTeachers
            : (sec.classTeacher ? [sec.classTeacher] : []);
          const secTeacherIds = secTeachers.map(t => t.id).filter(Boolean);
          list.push({
            id: `${c.id}_${sec.id}`,
            classId: c.id,
            sectionId: sec.id,
            name: c.name,
            section: sec.name,
            categoryId: c.categoryId || '',
            categoryName: c.category?.name || '',
            // Each section can have multiple class teachers (V-A and V-B can differ)
            classTeacherId: sec.classTeacherId || secTeacherIds[0] || '',
            classTeacher: sec.classTeacher || secTeachers[0] || null,
            classTeachers: secTeachers,
            classTeacherIds: secTeacherIds,
            suggestedTeacherIds: Array.isArray(sec.suggestedTeacherIds) ? sec.suggestedTeacherIds : [],
            suggestedTeachers: Array.isArray(sec.suggestedTeachers) ? sec.suggestedTeachers : [],
            studentCount: sec._count?.students ?? 0,
            rawClass: c
          });
        });
      } else {
        const clsTeachers = Array.isArray(c.classTeachers) && c.classTeachers.length > 0
          ? c.classTeachers
          : (c.classTeacher ? [c.classTeacher] : []);
        const clsTeacherIds = clsTeachers.map(t => t.id).filter(Boolean);
        list.push({
          id: c.id,
          classId: c.id,
          sectionId: null,
          name: c.name,
          section: '',
          categoryId: c.categoryId || '',
          categoryName: c.category?.name || '',
          classTeacherId: c.classTeacherId || clsTeacherIds[0] || '',
          classTeacher: c.classTeacher || clsTeachers[0] || null,
          classTeachers: clsTeachers,
          classTeacherIds: clsTeacherIds,
          suggestedTeacherIds: Array.isArray(c.suggestedTeacherIds) ? c.suggestedTeacherIds : [],
          suggestedTeachers: Array.isArray(c.suggestedTeachers) ? c.suggestedTeachers : [],
          studentCount: c._count?.students ?? 0,
          rawClass: c
        });
      }
    });
    return sortClassesAscending(list);
  }, [rawClasses]);

  const uniqueClassNames = useMemo(() => {
    return [...new Set(flattenedClasses.map(c => c.name))].sort();
  }, [flattenedClasses]);

  // Sections offered in the filter depend on the selected category / class,
  // so picking a class only lists the sections that class really has.
  const uniqueSections = useMemo(() => {
    return [...new Set(
      flattenedClasses
        .filter(c => filters.categoryId === 'All' || c.categoryId === filters.categoryId)
        .filter(c => filters.className === 'All' || c.name === filters.className)
        .map(c => c.section)
        .filter(Boolean)
    )].sort();
  }, [flattenedClasses, filters.categoryId, filters.className]);

  const filteredClasses = useMemo(() => {
    return flattenedClasses.filter(c => {
      if (filters.categoryId !== 'All' && c.categoryId !== filters.categoryId) return false;
      if (filters.className !== 'All' && c.name !== filters.className) return false;
      if (filters.section !== 'All' && c.section !== filters.section) return false;
      if (showPendingOnly && ((c.classTeachers && c.classTeachers.length > 0) || c.classTeacherId)) return false;
      return true;
    });
  }, [flattenedClasses, filters, showPendingOnly]);

  const handleCarryForward = async (opts = {}) => {
    setBusySetupAction('carry');
    try {
      await carryForwardClasses(opts);
      toast.success(`Classes & sections carried forward to ${setupAcademicYear?.label || selectedYear?.label}`);
      notifyDataChanged('classes');
      await fetchData({ silent: true });
    } catch (err) {
      toast.error(err?.message || 'Failed to carry forward classes & sections');
    } finally {
      setBusySetupAction('');
    }
  };

  const handleCompleteSetup = async () => {
    setBusySetupAction('complete');
    try {
      await completeClassYearSetup();
      toast.success(`Class List setup completed for ${setupAcademicYear?.label || selectedYear?.label}`);
      notifyDataChanged('classes');
      await fetchData({ silent: true });
    } catch (err) {
      toast.error(err?.message || 'Failed to mark setup as completed');
    } finally {
      setBusySetupAction('');
    }
  };

  const handleUseSuggestedTeachers = async (e, cls) => {
    e.stopPropagation();
    if (!effectiveCanEdit || !cls.suggestedTeacherIds?.length) return;
    try {
      await updateClass(cls.classId, {
        ...(cls.sectionId ? { sectionId: cls.sectionId } : {}),
        classTeacherIds: cls.suggestedTeacherIds
      });
      toast.success(`Assigned suggested teacher(s) to ${cls.name}${cls.section ? ` - ${cls.section}` : ''}`);
      notifyDataChanged('classes');
      fetchData({ silent: true });
    } catch (err) {
      toast.error(err?.message || 'Failed to assign suggested teacher');
    }
  };

  const handleCreate = async (e) => {
    e.preventDefault();
    if (isReadOnly) {
      toast.error("Closed academic years are read-only.");
      return;
    }
    if (editingItem && !effectiveCanEdit) {
      toast.error("You do not have permission to edit classes.");
      return;
    }
    if (!editingItem && !effectiveCanCreate) {
      toast.error("You do not have permission to create classes.");
      return;
    }
    if (!formData.name.trim() || ((!editingItem || editingItem.sectionId) && !formData.section.trim())) {
      toast.error("Please fill all required fields.");
      return;
    }

    const normalizedName = formData.name.trim();
    const normalizedSection = formData.section.trim().toUpperCase();

    setSaving(true);
    try {
      const selectedTeacherIds = Array.isArray(formData.classTeacherIds)
        ? Array.from(new Set(formData.classTeacherIds.filter(Boolean)))
        : [];
      if (editingItem) {
        // Update class details (name, category, and classTeachers only if modified)
        await updateClass(editingItem.classId, buildUpdateClassPayload(editingItem, formData));

        // Update section name if section exists and name changed
        if (editingItem.sectionId && editingItem.section !== normalizedSection) {
          await updateSection(editingItem.classId, editingItem.sectionId, {
            name: normalizedSection
          });
        }
        toast.success("Class updated successfully");
      } else {
        // Check if class with same name already exists in tenant
        const existingClass = rawClasses.find(c => c.name.toLowerCase() === normalizedName.toLowerCase());

        if (existingClass) {
          const sectionExists = existingClass.sections?.some(s => s.name.toUpperCase() === normalizedSection);
          if (sectionExists) {
            toast.error(`Class "${normalizedName}" with Section "${normalizedSection}" already exists.`);
            setSaving(false);
            return;
          }
          // Add section to existing class
          const sectionRes = await createSection(existingClass.id, { name: normalizedSection });
          const newSectionId = sectionRes?.data?.id || sectionRes?.id || null;
          if (formData.categoryId && existingClass.categoryId !== formData.categoryId) {
            await updateClass(existingClass.id, { categoryId: formData.categoryId });
          }
          if (selectedTeacherIds.length > 0 && newSectionId) {
            // The teacher(s) head the NEW section only; sibling sections keep their own teachers
            await updateClass(existingClass.id, {
              classTeacherIds: selectedTeacherIds,
              sectionId: newSectionId
            });
          }
          toast.success("Section added to existing class successfully");
        } else {
          // Create new class with default section atomically
          await createClass({
            name: normalizedName,
            categoryId: formData.categoryId || null,
            defaultSection: normalizedSection,
            classTeacherIds: selectedTeacherIds
          });
          toast.success("Class created successfully");
        }
      }

      setFormData(EMPTY_FORM_DATA);
      setShowForm(false);
      setEditingItem(null);
      notifyDataChanged('classes');
      await fetchData({ silent: true });
    } catch (error) {
      console.error("Error saving class:", error);
      const msg = error.response?.data?.message || error.message || "Failed to save class";
      toast.error(msg);
    } finally {
      setSaving(false);
    }
  };

  const scrollToForm = () => {
    requestAnimationFrame(() => {
      formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      firstInputRef.current?.focus({ preventScroll: true });
    });
  };

  const handleCancelForm = () => {
    setShowForm(false);
    setEditingItem(null);
    setFormData(EMPTY_FORM_DATA);
  };

  const handleEditClick = (cls) => {
    if (!effectiveCanEdit) return;
    setEditingItem(cls);
    setFormData({
      ...buildClassEditFormData(cls),
      suggestedTeacherIds: Array.isArray(cls.suggestedTeacherIds) ? cls.suggestedTeacherIds : [],
      suggestedTeachers: Array.isArray(cls.suggestedTeachers) ? cls.suggestedTeachers : []
    });
    setShowForm(true);
    scrollToForm();
  };

  const handleDeleteClick = (item) => {
    if (!effectiveCanDelete) return;
    setConfirmModalState({ isOpen: true, item });
  };

  const executeDelete = async () => {
    if (!effectiveCanDelete) {
      toast.error(isReadOnly ? "Closed academic years are read-only." : "You do not have permission to delete classes.");
      return;
    }
    const item = confirmModalState.item;
    if (!item) return;

    try {
      const parentClass = rawClasses.find(c => c.id === item.classId);
      if (parentClass && Array.isArray(parentClass.sections) && parentClass.sections.length > 1 && item.sectionId) {
        // Delete specific section if class has multiple sections
        await deleteSection(item.classId, item.sectionId);
        toast.success("Section deleted successfully");
      } else {
        // Delete entire class
        await deleteClass(item.classId);
        toast.success("Class deleted successfully");
      }
      notifyDataChanged('classes');
      fetchData({ silent: true });
    } catch (error) {
      console.error("Error deleting class:", error);
      const status = error.status || error.response?.status;
      const message = error.message || error.response?.data?.message;
      if (status === 409) {
        toast.error(message || "Cannot delete class because students or dependencies are currently assigned.");
      } else if (status === 403) {
        toast.error(message || "You do not have permission to delete this class.");
      } else if (status === 404) {
        toast.error(message || "Class or section not found.");
      } else {
        toast.error(message || "Failed to delete class.");
      }
    } finally {
      setConfirmModalState({ isOpen: false, item: null });
    }
  };

  const handleAddCategory = async (e) => {
    e.preventDefault();
    if (!newCategoryName.trim()) return;
    try {
      await createClassCategory({
        name: newCategoryName.trim()
      });
      setNewCategoryName('');
      toast.success("Category added successfully");
      const catRes = await listClassCategories();
      setCategories(Array.isArray(catRes?.data) ? catRes.data : []);
      notifyDataChanged('classes');
    } catch (error) {
      console.error("Error adding category:", error);
      const msg = error.message || error.response?.data?.message || "Failed to add category";
      toast.error(msg);
    }
  };

  const handleDeleteCategory = async (catId) => {
    try {
      await deleteClassCategory(catId);
      toast.success("Category deleted");
      const catRes = await listClassCategories();
      setCategories(Array.isArray(catRes?.data) ? catRes.data : []);
      notifyDataChanged('classes');
    } catch (error) {
      console.error("Error deleting category:", error);
      const status = error.status || error.response?.status;
      const message = error.message || error.response?.data?.message;
      if (status === 409) {
        toast.error(message || "Cannot delete category in use by existing classes.");
      } else {
        toast.error(message || "Failed to delete category");
      }
    }
  };

  const getCategoryName = (catId) => {
    const cat = categories.find(c => c.id === catId);
    return cat ? cat.name : 'Unknown Category';
  };

  const handleDownloadTemplate = () => {
    const templateData = [
      {
        "Class Name": "Grade 10",
        "Section": "A",
        "Category": "High School"
      },
      {
        "Class Name": "Grade 10",
        "Section": "B",
        "Category": "High School"
      }
    ];
    const worksheet = XLSX.utils.json_to_sheet(templateData);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Classes Template");
    XLSX.writeFile(workbook, "Class_Import_Template.xlsx");
  };

  const handleExportClasses = () => {
    if (!rawClasses || rawClasses.length === 0) {
      toast.error("No class data available to export.");
      return;
    }

    const exportData = [];
    rawClasses.forEach(cls => {
      const categoryName = cls.category?.name || 'Unassigned';
      const teacherName = cls.classTeacher ? cls.classTeacher.name : 'Unassigned';

      if (cls.sections && cls.sections.length > 0) {
        cls.sections.forEach(sec => {
          const secNames = Array.isArray(sec.classTeachers) && sec.classTeachers.length > 0
            ? sec.classTeachers.map(t => t.name).filter(Boolean).join(', ')
            : (sec.classTeacher?.name || 'Unassigned');
          exportData.push({
            'Category': categoryName,
            'Class Name': cls.name,
            'Section': sec.name,
            'Class Teacher': secNames,
            'Student Count': sec._count?.students || 0
          });
        });
      } else {
        exportData.push({
          'Category': categoryName,
          'Class Name': cls.name,
          'Section': 'N/A',
          'Class Teacher': teacherName,
          'Student Count': cls._count?.students || 0
        });
      }
    });

    const worksheet = XLSX.utils.json_to_sheet(exportData);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Classes & Sections");
    XLSX.writeFile(workbook, `Classes_Export_${new Date().toISOString().slice(0, 10)}.xlsx`);
    toast.success("Class data exported successfully!");
  };

  const handleFileUpload = async () => {
    if (!importFile) {
      toast.error("Please select a file first.");
      return;
    }

    setImporting(true);
    const reader = new FileReader();

    reader.onload = async (e) => {
      try {
        const data = new Uint8Array(e.target.result);
        const workbook = XLSX.read(data, { type: 'array' });
        const sheetName = workbook.SheetNames[0];
        const worksheet = workbook.Sheets[sheetName];
        const jsonData = XLSX.utils.sheet_to_json(worksheet);

        if (jsonData.length === 0) {
          toast.error("The uploaded file is empty.");
          setImporting(false);
          return;
        }

        const rows = [];
        for (let i = 0; i < jsonData.length; i++) {
          const row = jsonData[i];
          const classNameRaw = row['Class Name'] || row['class name'] || row['Class'] || '';
          const sectionRaw = row['Section'] || row['section'] || '';
          const categoryRaw = row['Category'] || row['category'] || '';

          const className = String(classNameRaw).trim();
          const section = String(sectionRaw).trim().toUpperCase();
          const categoryText = String(categoryRaw).trim();

          if (className && section) {
            rows.push({
              className,
              section,
              category: categoryText || undefined
            });
          }
        }

        if (rows.length === 0) {
          toast.error("No valid class/section rows found in the uploaded file.");
          setImporting(false);
          return;
        }

        const response = await bulkImportClasses({ rows });
        const result = response?.data || {};

        const addedCount = result.addedCount || 0;
        const categoryCreationCount = result.categoryCreationCount || 0;
        const skippedCount = result.skippedCount || 0;

        notifyDataChanged('classes');
        await fetchData();

        toast.success(`Imported ${addedCount} classes/sections. Created ${categoryCreationCount} new categories. (Skipped: ${skippedCount})`);
        setShowImportModal(false);
        setImportFile(null);
      } catch (err) {
        console.error("Error during import:", err);
        toast.error(err?.message || "Failed to process import file.");
      } finally {
        setImporting(false);
      }
    };

    reader.onerror = () => {
      toast.error("Failed to read file");
      setImporting(false);
    };

    reader.readAsArrayBuffer(importFile);
  };

  if (loading) {
    return (
      <div className="p-8 max-w-7xl mx-auto animate-fade-in-up">
        <TableSkeleton rows={5} columns={4} />
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-8 max-w-7xl mx-auto w-full">
      <div className="flex flex-col md:flex-row justify-between items-start md:items-end mb-8 gap-4 w-full">
        <div className="w-full md:w-auto">
          <h1 className="text-3xl font-bold text-slate-900 dark:text-white">Class & Section Management</h1>
          <p className="text-slate-500 dark:text-slate-400 mt-1">Define the academic structure and categories of your institution.</p>
        </div>
        <div className="flex gap-3 flex-wrap w-full md:w-auto">
          {effectiveCanCreate && (
            <button
              onClick={() => setShowCategoryModal(true)}
              className="px-4 py-2 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 rounded-xl font-medium hover:bg-slate-50 dark:hover:bg-slate-800 shadow-sm flex items-center gap-2 transition-colors"
            >
              <LuTags size={18} /> Manage Categories
            </button>
          )}
          {effectiveCanCreate && (
            <button
              onClick={() => setShowImportModal(true)}
              className="px-4 py-2 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 rounded-xl font-medium hover:bg-slate-50 dark:hover:bg-slate-800 shadow-sm flex items-center gap-2 transition-colors"
            >
              <LuUpload size={18} /> Bulk Import
            </button>
          )}
          <button
            onClick={handleExportClasses}
            className="px-4 py-2 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 rounded-xl font-medium hover:bg-slate-50 dark:hover:bg-slate-800 shadow-sm flex items-center gap-2 transition-colors"
          >
            <LuDownload size={18} /> Export Data
          </button>
          {effectiveCanCreate && (
            <button
              onClick={() => {
                if (showForm) {
                  handleCancelForm();
                } else {
                  setEditingItem(null);
                  setFormData({ ...EMPTY_FORM_DATA, suggestedTeachers: [], suggestedTeacherIds: [] });
                  setShowForm(true);
                  scrollToForm();
                }
              }}
              className="px-4 py-2 bg-primary-600 text-white rounded-xl font-medium hover:bg-primary-700 shadow-sm flex items-center gap-2 transition-colors"
            >
              {showForm ? 'Cancel' : <><Plus size={18} /> Create New Class</>}
            </button>
          )}
        </div>
      </div>

      <AcademicYearSetupPanel
        moduleTitle="Classes & Sections"
        carryForwardLabel="Carry Forward Classes & Sections"
        unitLabel="class/section"
        academicYear={setupAcademicYear || selectedYear}
        setup={yearSetup}
        hasWritePermission={hasCreatePermission || hasEditPermission}
        showPendingOnly={showPendingOnly}
        onTogglePendingOnly={() => setShowPendingOnly((prev) => !prev)}
        onCarryForward={handleCarryForward}
        onCompleteSetup={handleCompleteSetup}
        onCreateManual={() => setShowForm(true)}
        busyAction={busySetupAction}
      />

      {showForm && (
        <div
          ref={formRef}
          className={`mb-8 p-6 bg-white dark:bg-slate-900 rounded-2xl shadow-sm animate-fade-in-down ${
            editingItem
              ? 'border-2 border-primary-500 ring-2 ring-primary-500/20'
              : 'border border-slate-200 dark:border-slate-700'
          }`}
        >
          <h3 className="text-lg font-bold text-slate-900 dark:text-white mb-4">
            {editingItem
              ? `Edit Class — ${editingItem.name}${editingItem.section ? ` ${editingItem.section}` : ''}`
              : 'Add New Class'}
          </h3>
          <form onSubmit={handleCreate} className="grid grid-cols-1 md:grid-cols-2 2xl:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_minmax(0,0.8fr)_minmax(0,1.2fr)_auto] gap-4 items-end">
            <div className="min-w-0">
              <label className="block text-sm font-semibold text-slate-700 dark:text-slate-200 mb-1 whitespace-nowrap">Category (Optional)</label>
              <select
                value={formData.categoryId}
                onChange={(e) => setFormData({ ...formData, categoryId: e.target.value })}
                className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-primary-500 bg-white dark:bg-slate-900 shadow-sm"
              >
                <option value="">Select Category...</option>
                {categories.map(cat => (
                  <option key={cat.id} value={cat.id}>{cat.name}</option>
                ))}
              </select>
            </div>
            <div className="min-w-0">
              <label className="block text-sm font-semibold text-slate-700 dark:text-slate-200 mb-1 whitespace-nowrap">Class Name <span className="text-red-500">*</span></label>
              <input
                ref={firstInputRef}
                type="text"
                value={formData.name}
                onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                placeholder="e.g., LKG, Class 5, Class 10"
                className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-all"
                required
              />
            </div>
            <div className="min-w-0">
              <label className="block text-sm font-semibold text-slate-700 dark:text-slate-200 mb-1 whitespace-nowrap">Section <span className="text-red-500">*</span></label>
              <input
                type="text"
                value={formData.section}
                onChange={(e) => setFormData({ ...formData, section: e.target.value })}
                placeholder="e.g., A, B, C"
                className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-primary-500 focus:border-transparent uppercase placeholder:normal-case transition-all"
                required
              />
            </div>
            <div className="min-w-0">
              <label className="block text-sm font-semibold text-slate-700 dark:text-slate-200 mb-1 whitespace-nowrap">
                Class Teachers (Optional)
                {formData.classTeacherIds.length > 0 && (
                  <span className="ml-1.5 text-xs font-bold text-primary-600">({formData.classTeacherIds.length} selected)</span>
                )}
              </label>
              {editingItem && formData.classTeacherIds.length === 0 && formData.suggestedTeachers?.length > 0 && (
                <div className="mb-1.5 flex items-center justify-between gap-2 px-2.5 py-1 rounded-lg bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 text-xs">
                  <span className="text-amber-800 dark:text-amber-300 truncate">
                    Suggested: {formData.suggestedTeachers.map(t => t.name).join(', ')}
                  </span>
                  <button
                    type="button"
                    onClick={() => setFormData(prev => ({ ...prev, classTeacherIds: prev.suggestedTeacherIds || [] }))}
                    className="font-bold text-primary-600 hover:text-primary-700 shrink-0"
                  >
                    Apply
                  </button>
                </div>
              )}
              <div className="max-h-36 overflow-y-auto px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-sm space-y-1">
                {teachersList.length === 0 ? (
                  <p className="text-xs text-slate-400 py-1">No teachers available</p>
                ) : (
                  teachersList.map(t => {
                    const checked = formData.classTeacherIds.includes(t.id);
                    return (
                      <label key={t.id} className="flex items-center gap-2 py-1 px-1.5 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer text-sm">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            const next = e.target.checked
                              ? [...formData.classTeacherIds, t.id]
                              : formData.classTeacherIds.filter(id => id !== t.id);
                            setFormData({ ...formData, classTeacherIds: next, classTeacherId: next[0] || '' });
                          }}
                          className="w-4 h-4 text-primary-600 rounded border-slate-300 dark:border-slate-600 focus:ring-primary-500"
                        />
                        <span className="text-slate-800 dark:text-slate-200 truncate">{t.name} ({t.employeeId || t.designation || 'Teacher'})</span>
                      </label>
                    );
                  })
                )}
              </div>
            </div>
            <div className="flex items-center gap-2 md:col-span-2 2xl:col-span-1 w-full md:w-fit">
              <button
                type="submit"
                disabled={saving}
                className="px-6 py-2.5 bg-slate-900 text-white rounded-xl text-sm font-semibold hover:bg-slate-800 disabled:opacity-50 transition-colors h-[46px] shrink-0 whitespace-nowrap flex-1 md:flex-initial"
              >
                {saving ? 'Saving...' : (editingItem ? 'Update Class' : 'Save Class')}
              </button>
              {editingItem && (
                <button
                  type="button"
                  onClick={handleCancelForm}
                  disabled={saving}
                  className="px-4 py-2.5 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 rounded-xl text-sm font-semibold hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors h-[46px] shrink-0"
                >
                  Cancel
                </button>
              )}
            </div>
          </form>
        </div>
      )}

      {flattenedClasses.length > 0 && (
        <div className="mb-6 p-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl shadow-sm flex flex-col md:flex-row gap-4 items-center">
          <div className="flex items-center gap-2 text-slate-500 dark:text-slate-400 font-medium">
            <LuFilter size={18} />
            <span>Filters:</span>
          </div>
          <select
            value={filters.categoryId}
            onChange={(e) => setFilters({ ...filters, categoryId: e.target.value, section: 'All' })}
            className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 focus:ring-2 focus:ring-primary-500 outline-none"
          >
            <option value="All">All Categories</option>
            {categories.map(cat => (
              <option key={cat.id} value={cat.id}>{cat.name}</option>
            ))}
          </select>

          <select
            value={filters.className}
            onChange={(e) => setFilters({ ...filters, className: e.target.value, section: 'All' })}
            className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 focus:ring-2 focus:ring-primary-500 outline-none"
          >
            <option value="All">All Classes</option>
            {uniqueClassNames.map(name => (
              <option key={name} value={name}>{name}</option>
            ))}
          </select>

          <select
            value={filters.section}
            onChange={(e) => setFilters({ ...filters, section: e.target.value })}
            className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 focus:ring-2 focus:ring-primary-500 outline-none"
          >
            <option value="All">All Sections</option>
            {uniqueSections.map(sec => (
              <option key={sec} value={sec}>{sec}</option>
            ))}
          </select>

          {(filters.categoryId !== 'All' || filters.className !== 'All' || filters.section !== 'All') && (
            <button
              onClick={() => setFilters({ categoryId: 'All', className: 'All', section: 'All' })}
              className="text-sm text-primary-600 hover:text-primary-700 font-bold ml-auto"
            >
              Clear Filters
            </button>
          )}
        </div>
      )}

      {filteredClasses.length === 0 ? (
        (yearSetup?.status === 'SETUP_REQUIRED' && flattenedClasses.length === 0 && !showForm && !isReadOnly) ? null : (
          <div className="text-center py-20 bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-700 shadow-sm">
            <div className="w-16 h-16 bg-slate-100 dark:bg-slate-700 rounded-full flex items-center justify-center mx-auto mb-4">
              <BookOpen size={32} className="text-slate-400 dark:text-slate-300" />
            </div>
            <h3 className="text-lg font-bold text-slate-900 dark:text-white">
              {flattenedClasses.length === 0 ? 'No classes found' : 'No classes match filters'}
            </h3>
            <p className="text-slate-500 dark:text-slate-400 mt-1 mb-6">
              {flattenedClasses.length === 0
                ? (isReadOnly ? `No classes were configured for ${selectedYear?.label}.` : 'Start by creating classes and sections for this academic year.')
                : 'Try adjusting or clearing your filters.'}
            </p>
            {flattenedClasses.length === 0 && effectiveCanCreate && (
              <button
                onClick={() => {
                  setEditingItem(null);
                  setFormData({ ...EMPTY_FORM_DATA, suggestedTeachers: [], suggestedTeacherIds: [] });
                  setShowForm(true);
                  scrollToForm();
                }}
                className="px-6 py-2.5 bg-primary-600 text-white rounded-xl font-medium hover:bg-primary-700 transition-colors"
              >
                Create Your First Class
              </button>
            )}
          </div>
        )
      ) : (
        <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-6">
          {filteredClasses.map((cls) => (
            <div
              key={cls.id}
              onClick={() => effectiveCanEdit && handleEditClick(cls)}
              className={`bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-700 shadow-sm p-6 hover:shadow-md transition-shadow relative group ${effectiveCanEdit ? 'cursor-pointer' : 'cursor-default'}`}
            >
              <div className="absolute top-4 right-4 flex items-center gap-1.5 z-10">
                {effectiveCanEdit && (
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); handleEditClick(cls); }}
                    className="min-w-[36px] min-h-[36px] p-2 flex items-center justify-center text-slate-500 dark:text-slate-300 opacity-75 group-hover:opacity-100 hover:opacity-100 hover:text-primary-600 hover:bg-primary-50 dark:hover:bg-slate-800 rounded-lg transition-all"
                    title="Edit Class"
                    aria-label="Edit class"
                  >
                    <Pencil size={18} />
                  </button>
                )}
                {effectiveCanDelete && (
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); handleDeleteClick(cls); }}
                    className="min-w-[36px] min-h-[36px] p-2 flex items-center justify-center text-slate-500 dark:text-slate-300 opacity-75 group-hover:opacity-100 hover:opacity-100 hover:text-red-600 hover:bg-red-50 dark:hover:bg-slate-800 rounded-lg transition-all"
                    title={selectedYear?.isCurrent === false ? `Remove from ${selectedYear.label}` : 'Delete Class'}
                    aria-label="Delete class"
                  >
                    <Trash2 size={18} />
                  </button>
                )}
              </div>

              <div className="flex items-center gap-4 mb-4">
                <div className="w-12 h-12 bg-primary-50 text-primary-600 rounded-xl flex items-center justify-center shrink-0">
                  <BookOpen size={24} />
                </div>
                <div>
                  <h3 className="text-xl font-bold text-slate-900 dark:text-white">{cls.name}</h3>
                  <div className="flex items-center gap-2 mt-1 flex-wrap">
                    {getSectionName(cls) && (
                      <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-bold bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700">
                        Section {getSectionName(cls)}
                      </span>
                    )}
                    {cls.categoryId && (
                      <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-bold bg-primary-50 text-primary-700 border border-primary-100">
                        {getCategoryName(cls.categoryId)}
                      </span>
                    )}
                    {((cls.classTeachers && cls.classTeachers.length > 0) || cls.classTeacher?.name) ? (
                      <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-bold bg-indigo-50 text-indigo-700 dark:bg-indigo-900/30 dark:text-indigo-300 border border-indigo-100 dark:border-indigo-800 gap-1">
                        <LuGraduationCap size={12} /> Teacher: {cls.classTeachers?.length ? cls.classTeachers.map(t => t.name).filter(Boolean).join(', ') : cls.classTeacher.name}
                      </span>
                    ) : (
                      <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-bold bg-amber-50 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300 border border-amber-200 dark:border-amber-800 gap-1">
                        <LuGraduationCap size={12} /> Pending / Not Assigned
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {!(cls.classTeachers?.length > 0 || cls.classTeacher?.name) && cls.suggestedTeachers?.length > 0 && effectiveCanEdit && (
                <div className="mb-3 px-3 py-2 rounded-xl bg-amber-50/70 dark:bg-amber-900/20 border border-amber-200/80 dark:border-amber-800 flex items-center justify-between gap-2 text-xs">
                  <span className="text-amber-800 dark:text-amber-300 flex items-center gap-1.5 truncate">
                    <LuSparkles size={13} className="shrink-0" />
                    Suggested: {cls.suggestedTeachers.map(t => t.name).join(', ')}
                  </span>
                  <button
                    type="button"
                    onClick={(e) => handleUseSuggestedTeachers(e, cls)}
                    className="font-bold text-primary-600 hover:text-primary-700 shrink-0"
                  >
                    Use Suggested
                  </button>
                </div>
              )}

              <div className="flex items-center gap-2 text-slate-500 dark:text-slate-400 text-sm mt-4 pt-4 border-t border-slate-100 dark:border-slate-800">
                <Users size={16} />
                <span>
                  {selectedYear?.isCurrent === false
                    ? '0 Students (Not duplicated on carry-forward)'
                    : `${cls.studentCount} Students currently assigned`}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Category Management Modal */}
      {showCategoryModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm animate-fade-in">
          <div className="bg-white dark:bg-slate-900 rounded-2xl w-full max-w-md overflow-hidden shadow-xl animate-scale-up">
            <div className="p-6 border-b border-slate-100 dark:border-slate-800 flex justify-between items-center">
              <div>
                <h3 className="text-lg font-bold text-slate-900 dark:text-white">Manage Categories</h3>
                <p className="text-sm text-slate-500 dark:text-slate-400">Add or remove custom class categories</p>
              </div>
              <button onClick={() => setShowCategoryModal(false)} className="text-slate-400 dark:text-slate-300 hover:text-slate-600 dark:hover:text-slate-300 p-2 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors">
                <LuX size={20} />
              </button>
            </div>
            <div className="p-6 bg-slate-50 dark:bg-slate-800">
              <form onSubmit={handleAddCategory} className="flex gap-2">
                <input
                  type="text"
                  value={newCategoryName}
                  onChange={(e) => setNewCategoryName(e.target.value)}
                  placeholder="New category name..."
                  className="flex-1 px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-primary-500 focus:border-transparent outline-none"
                  required
                />
                <button
                  type="submit"
                  className="px-4 py-2 bg-slate-900 text-white rounded-xl text-sm font-semibold hover:bg-slate-800 transition-colors flex items-center gap-2"
                >
                  <Plus size={16} /> Add
                </button>
              </form>
            </div>
            <div className="max-h-64 overflow-y-auto p-2">
              {categories.map(cat => (
                <div key={cat.id} className="flex items-center justify-between p-3 mx-2 my-1 bg-white dark:bg-slate-900 rounded-xl border border-slate-100 dark:border-slate-800 hover:border-slate-200 transition-colors">
                  <span className="font-semibold text-slate-700 dark:text-slate-200">{cat.name}</span>
                  <button
                    onClick={() => handleDeleteCategory(cat.id)}
                    className="text-red-500 hover:text-red-700 p-1.5 hover:bg-red-50 dark:hover:bg-slate-800 rounded-lg transition-colors"
                    title="Delete category"
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
              ))}
            </div>
            <div className="p-4 border-t border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-800 text-right">
              <button
                onClick={() => setShowCategoryModal(false)}
                className="px-6 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 rounded-xl font-bold hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bulk Import Modal */}
      {showImportModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm animate-fade-in">
          <div className="bg-white dark:bg-slate-900 rounded-2xl w-full max-w-md overflow-hidden shadow-xl animate-scale-up">
            <div className="p-6 border-b border-slate-100 dark:border-slate-800 flex justify-between items-center">
              <div>
                <h3 className="text-lg font-bold text-slate-900 dark:text-white">Bulk Import Classes</h3>
                <p className="text-sm text-slate-500 dark:text-slate-400">Upload an Excel file to create multiple classes.</p>
              </div>
              <button onClick={() => setShowImportModal(false)} className="text-slate-400 dark:text-slate-300 hover:text-slate-600 dark:hover:text-slate-300 p-2 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors">
                <LuX size={20} />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <div className="bg-slate-50 dark:bg-slate-800/50 p-4 rounded-xl border border-slate-100 dark:border-slate-700">
                <h4 className="text-sm font-semibold text-slate-900 dark:text-white mb-2">Instructions:</h4>
                <ul className="text-sm text-slate-600 dark:text-slate-400 list-disc list-inside space-y-1">
                  <li>Download the template file.</li>
                  <li>Fill in <b>Class Name</b> and <b>Section</b> (Mandatory).</li>
                  <li>Fill in <b>Category</b> (Optional). New categories will be auto-created.</li>
                  <li>Upload the filled file below.</li>
                </ul>
                <button
                  onClick={handleDownloadTemplate}
                  className="mt-3 text-primary-600 hover:text-primary-700 text-sm font-semibold flex items-center gap-1 transition-colors"
                >
                  <LuFileDown size={16} /> Download Template
                </button>
              </div>

              <div>
                <label className="block text-sm font-semibold text-slate-700 dark:text-slate-200 mb-2">Select Excel File</label>
                <input
                  type="file"
                  accept=".xlsx, .xls, .csv"
                  onChange={(e) => setImportFile(e.target.files[0])}
                  className="w-full text-sm text-slate-500 file:mr-4 file:py-2.5 file:px-4 file:rounded-xl file:border-0 file:text-sm file:font-semibold file:bg-primary-50 file:text-primary-700 hover:file:bg-primary-100 transition-all border border-slate-200 dark:border-slate-700 rounded-xl"
                />
              </div>
            </div>

            <div className="p-4 border-t border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-800 flex justify-end gap-3">
              <button
                onClick={() => setShowImportModal(false)}
                className="px-4 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 rounded-xl font-bold hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={handleFileUpload}
                disabled={importing || !importFile}
                className="px-6 py-2 bg-primary-600 text-white rounded-xl font-bold hover:bg-primary-700 disabled:opacity-50 transition-colors flex items-center gap-2"
              >
                {importing ? 'Importing...' : <><LuUpload size={18} /> Start Import</>}
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmModal
        isOpen={confirmModalState.isOpen}
        onClose={() => setConfirmModalState({ isOpen: false, item: null })}
        onConfirm={executeDelete}
        title={confirmModalState.item?.sectionId && rawClasses.find(c => c.id === confirmModalState.item?.classId)?.sections?.length > 1 ? "Delete Section" : "Delete Class"}
        message={
          selectedYear?.isCurrent === false
            ? `Remove ${confirmModalState.item?.name || 'this class'}${confirmModalState.item?.section ? ` - Section ${confirmModalState.item.section}` : ''} from academic year ${selectedYear.label}? Previous academic years and historical records will not be affected.`
            : (confirmModalState.item?.sectionId && rawClasses.find(c => c.id === confirmModalState.item?.classId)?.sections?.length > 1
              ? "Are you sure you want to delete this section? Make sure no students are currently assigned to it."
              : "Are you sure you want to delete this class? Make sure no students are currently assigned to it.")
        }
        confirmText={selectedYear?.isCurrent === false ? "Remove" : "Delete"}
        type="danger"
      />
    </div>
  );
}

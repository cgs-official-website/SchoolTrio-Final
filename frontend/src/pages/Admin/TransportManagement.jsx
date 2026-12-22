import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useAuth } from '../../context/AuthContext';
import { useAcademicYear } from '../../context/AcademicYearContext';
import {
  listVehicles,
  createVehicle,
  updateVehicle,
  deleteVehicle,
  listRoutes,
  createRoute,
  updateRoute,
  deleteRoute,
  listTransportAssignments,
  unassignStudentFromRoute,
  getTransportYearOverview,
  startTransportYearSetup,
  approveTransportYearSetup,
  reopenTransportYearSetup,
  cancelTransportYearSetup,
  generateTransportYearInvoices
} from '../../api/transport';
import BusStopTab from './transport/BusStopTab';
import BusFeeTab from './transport/BusFeeTab';
import StudentMappingTab from './transport/StudentMappingTab';
import { createTransportDataAdapter } from './transport/transportDataAdapter';
import { ExportButtons, Field, Modal, EmptyState, inputCls, primaryBtn, ghostBtn, cardCls, thCls, tdCls, theadRowCls } from './transport/ui';
import { exportRowsToExcel, exportRowsToPdf, exportReportWithHeader, formatDisplayDate } from '../../utils/transportExport';
import { getSchoolSettings } from '../../api/settings';
import {
  LuBus as Bus,
  LuPlus as Plus,
  LuX as X,
  LuUsers as Users,
  LuPhone as Phone,
  LuNavigation as Navigation,
  LuTriangleAlert as AlertTriangle,
  LuCircleCheck as CheckCircle2,
  LuCalendar as Calendar,
  LuSearch as Search,
  LuFilter as Filter,
  LuShieldAlert as ShieldAlert,
  LuMapPin as MapPin,
  LuIndianRupee as IndianRupee,
  LuLock as Lock,
  LuRotateCcw as RotateCcw,
  LuBan as Ban
} from 'react-icons/lu';
import { Edit, Trash2, Eye, FileSpreadsheet, FileText } from 'lucide-react';
import ConfirmModal from '../../components/ConfirmModal';
import toast from 'react-hot-toast';
import usePermissions from '../../hooks/usePermissions';
import { validateVehicleRegistrationNumber } from '../../utils/validationUtils';
import { useLiveDataRefresh } from '../../hooks/useLiveDataRefresh';
import { notifyDataChanged } from '../../utils/liveData';

export default function TransportManagement() {
  const { userProfile } = useAuth();
  const { selected: selectedYear } = useAcademicYear();
  const isCurrentYearView = !selectedYear || selectedYear.isCurrent;
  const isClosedYear = Boolean(selectedYear && selectedYear.status === 'CLOSED');
  const adapter = useMemo(
    () => createTransportDataAdapter({ mode: isCurrentYearView ? 'live' : 'year', yearId: selectedYear?.id }),
    [isCurrentYearView, selectedYear?.id]
  );
  const { canCreate, canEdit, canDelete } = usePermissions();
  const hasCreatePermission = userProfile?.role?.toLowerCase() === 'admin' || userProfile?.role?.toLowerCase() === 'superadmin' || canCreate('transport');
  const hasEditPermission = userProfile?.role?.toLowerCase() === 'admin' || userProfile?.role?.toLowerCase() === 'superadmin' || canEdit('transport');
  const hasDeletePermission = userProfile?.role?.toLowerCase() === 'admin' || userProfile?.role?.toLowerCase() === 'superadmin' || canDelete('transport');

  const [activeTab, setActiveTab] = useState('routes'); // 'routes' | 'stops' | 'fees' | 'assignments' | 'vehicles'
  const [mappingPreset, setMappingPreset] = useState(null);
  const [assignmentRows, setAssignmentRows] = useState([]);
  const [schoolInfo, setSchoolInfo] = useState({ name: '', address: '', academicYear: '' });
  const [currentYearOverview, setCurrentYearOverview] = useState(null);
  const [generatingInvoices, setGeneratingInvoices] = useState(false);

  // Upcoming / non-current academic year workflow state
  const [yearOverview, setYearOverview] = useState(null);
  const [overviewError, setOverviewError] = useState(null);
  const [sourceYearId, setSourceYearId] = useState('');
  const [startingSetup, setStartingSetup] = useState(false);
  const [startError, setStartError] = useState(null);
  const [highlightRowId, setHighlightRowId] = useState(null);
  const [blockersModalOpen, setBlockersModalOpen] = useState(false);
  const [reopenModalOpen, setReopenModalOpen] = useState(false);
  const [reopenReason, setReopenReason] = useState('');
  const [cancelModalOpen, setCancelModalOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [actionBusy, setActionBusy] = useState(false);

  const yearStatus = yearOverview?.status || (isClosedYear ? 'CLOSED' : 'NOT_STARTED');
  const hasActiveYearSetup = Boolean(
    yearOverview?.hasActiveSetup ||
    yearStatus === 'DRAFT' ||
    yearStatus === 'APPROVED' ||
    yearStatus === 'ACTIVATED'
  );
  const isYearReadOnly = adapter.isYearMode && (yearStatus === 'APPROVED' || yearStatus === 'ACTIVATED' || isClosedYear);
  const canCreateThisView = hasCreatePermission && !isYearReadOnly;
  const canEditThisView = hasEditPermission && !isYearReadOnly;
  const canDeleteThisView = hasDeletePermission && !isYearReadOnly;

  // school name / address / academic year printed at the top of the bus route list
  useEffect(() => {
    getSchoolSettings()
      .then((res) => {
        const d = res?.data || res || {};
        setSchoolInfo({
          name: d.name || d.schoolName || '',
          address: d.address || d.location || '',
          academicYear: d.academicConfig?.currentYear || ''
        });
      })
      .catch(() => { });
  }, []);

  const [routes, setRoutes] = useState([]);
  const [routeSearch, setRouteSearch] = useState('');
  const [loading, setLoading] = useState(true);

  // Vehicles state
  const [vehicles, setVehicles] = useState([]);
  const [loadingVehicles, setLoadingVehicles] = useState(true);
  const [vehicleSearchQuery, setVehicleSearchQuery] = useState('');
  const [vehicleStatusFilter, setVehicleStatusFilter] = useState('all'); // 'all' | 'Active' | 'Inactive'
  const [vehicleComplianceFilter, setVehicleComplianceFilter] = useState('all'); // 'all' | 'expiring' | 'expired'

  // Modals state
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showViewModal, setShowViewModal] = useState(false);
  const [selectedRouteToView, setSelectedRouteToView] = useState(null);
  const [confirmDeleteState, setConfirmDeleteState] = useState({ isOpen: false, id: null, name: '' });

  // Vehicle Modals state
  const [showVehicleModal, setShowVehicleModal] = useState(false);
  const [showViewVehicleModal, setShowViewVehicleModal] = useState(false);
  const [selectedVehicleToView, setSelectedVehicleToView] = useState(null);
  const [vehicleConfirmDeleteState, setVehicleConfirmDeleteState] = useState({ isOpen: false, id: null, name: '' });

  // Forms state
  const [creating, setCreating] = useState(false);
  const [newRoute, setNewRoute] = useState({
    name: '',
    vehicleNumber: '',
    vehicleId: '',
    driverName: '',
    driverPhone: '',
    capacity: '',
    customData: {}
  });

  // Vehicle Form State
  const [savingVehicle, setSavingVehicle] = useState(false);
  const [vehicleErrors, setVehicleErrors] = useState({});
  const [newVehicle, setNewVehicle] = useState({
    vehicleName: '',
    vehicleModel: '',
    registrationNumber: '',
    seatingCapacity: '',
    assignedRouteIds: [],
    fcExpiryDate: '',
    insuranceExpiryDate: '',
    permitExpiryDate: '',
    roadTaxExpiryDate: '',
    pollutionCertificateExpiryDate: '',
    status: 'Active'
  });

  // Student assignments tab search

  // Helpers to map REST payloads to component state
  const mapVehicleFromRest = useCallback((v) => ({
    id: v.id,
    vehicleName: v.customData?.vehicleName || v.model || v.registrationNumber,
    vehicleModel: v.model || v.customData?.vehicleModel || '',
    vehicleCode: v.customData?.vehicleCode || '',
    registrationNumber: v.registrationNumber,
    seatingCapacity: v.capacity,
    fcExpiryDate: v.fitnessExpiry || v.customData?.fcExpiryDate || '',
    insuranceExpiryDate: v.insuranceExpiry || v.customData?.insuranceExpiryDate || '',
    pollutionCertificateExpiryDate: v.pollutionExpiry || v.customData?.pollutionCertificateExpiryDate || '',
    permitExpiryDate: v.customData?.permitExpiryDate || '',
    roadTaxExpiryDate: v.customData?.roadTaxExpiryDate || '',
    assignedRouteIds: (v.routes || []).map(r => r.id),
    status: v.status || 'Active',
    customData: v.customData || {}
  }), []);

  const mapRouteFromRest = useCallback((r) => ({
    id: r.id,
    name: r.name,
    routeNumber: r.routeNumber || '',
    vehicleNumber: r.vehicle?.registrationNumber || r.routeNumber || 'N/A',
    vehicleName: r.vehicle?.customData?.vehicleName || r.vehicle?.model || '',
    vehicleId: r.vehicleId || null,
    driverName: r.driverName || '',
    driverPhone: String(r.driverPhone || '').replace(/\D/g, '').slice(-10),
    capacity: r.capacity || 30,
    assignedStudents: r.students ? r.students.map(s => s.id) : [],
    stops: r.stops || [],
    customData: r.customData || {}
  }), []);

  const loadAllTransportData = useCallback(async () => {
    setLoading(true);
    setLoadingVehicles(true);
    try {
      if (adapter.isYearMode) {
        let ov = null;
        try {
          const ovRes = await getTransportYearOverview(
            selectedYear.id,
            sourceYearId ? { sourceYearId } : {}
          );
          ov = ovRes?.data || ovRes || null;
          setYearOverview(ov);
          setOverviewError(null);
        } catch (ovErr) {
          setOverviewError(ovErr?.message || `Failed to load transport setup for ${selectedYear?.label || 'selected year'}.`);
          const vehRes = await listVehicles().catch(() => ({ data: [] }));
          setVehicles((Array.isArray(vehRes?.data) ? vehRes.data : []).map(mapVehicleFromRest));
          setRoutes([]);
          setAssignmentRows([]);
          return;
        }

        const setupActive = Boolean(
          ov?.hasActiveSetup ||
          ov?.status === 'DRAFT' ||
          ov?.status === 'APPROVED' ||
          ov?.status === 'ACTIVATED'
        );

        if (!setupActive && !isClosedYear) {
          const vehRes = await listVehicles();
          const rawVehicles = Array.isArray(vehRes?.data) ? vehRes.data : [];
          setVehicles(rawVehicles.map(mapVehicleFromRest));
          setRoutes([]);
          setAssignmentRows([]);
          return;
        }
      }

      const [routesRes, vehiclesRes, assignmentsRes] = await Promise.all([
        adapter.listRoutes(),
        listVehicles(),
        adapter.listAssignments().catch(() => ({ data: [] }))
      ]);

      const rawRoutes = Array.isArray(routesRes?.data) ? routesRes.data : [];
      const rawVehicles = Array.isArray(vehiclesRes?.data) ? vehiclesRes.data : [];
      const rawAssignments = Array.isArray(assignmentsRes?.data) ? assignmentsRes.data : [];

      const mappedVehicles = rawVehicles.map(mapVehicleFromRest);
      const mappedRoutes = rawRoutes.map(mapRouteFromRest);

      // Students per bus route
      const routeStudentMap = new Map();
      rawAssignments.forEach((a) => {
        if (a.status === 'REJECTED') return;
        const rId = a.transportRouteId || a.yearRouteId || a.routeId;
        if (!rId) return;
        if (!routeStudentMap.has(rId)) routeStudentMap.set(rId, []);
        routeStudentMap.get(rId).push(a.id);
      });

      const routesWithStudents = mappedRoutes.map((r) => ({
        ...r,
        assignedStudents: routeStudentMap.get(r.id) || r.assignedStudents || []
      }));

      setVehicles(mappedVehicles);
      setRoutes(routesWithStudents);
      setAssignmentRows(rawAssignments);
    } catch (err) {
      console.error('Error loading transport data:', err);
      toast.error('Failed to load transport data.');
    } finally {
      setLoading(false);
      setLoadingVehicles(false);
    }
  }, [adapter, selectedYear?.id, selectedYear?.label, sourceYearId, isClosedYear, mapVehicleFromRest, mapRouteFromRest]);

  useEffect(() => {
    loadAllTransportData();
  }, [loadAllTransportData]);

  // Live data synchronization for transport routes, vehicles, and student assignments
  useLiveDataRefresh(loadAllTransportData, [loadAllTransportData], 'transport');

  // Clear transient UI filters & reload overview when global selected Academic Year changes
  useEffect(() => {
    setRouteSearch('');
    setMappingPreset(null);
    setHighlightRowId(null);
    setSourceYearId('');
    setStartError(null);
    setOverviewError(null);
    setYearOverview(null);
    setRoutes([]);
    setAssignmentRows([]);
    setBlockersModalOpen(false);
    setReopenModalOpen(false);
    setReopenReason('');
    setCancelModalOpen(false);
    setCancelReason('');
    setShowCreateModal(false);
    setShowViewModal(false);
    setSelectedRouteToView(null);
    setActiveTab('routes');
    if (selectedYear?.id && isCurrentYearView) {
      getTransportYearOverview(selectedYear.id)
        .then((res) => setCurrentYearOverview(res?.data || res || null))
        .catch(() => setCurrentYearOverview(null));
    } else {
      setCurrentYearOverview(null);
    }
  }, [selectedYear?.id, isCurrentYearView]);

  const handleStartSetup = async () => {
    if (!selectedYear?.id) return;
    setStartingSetup(true);
    setStartError(null);
    try {
      const res = await startTransportYearSetup(
        selectedYear.id,
        sourceYearId ? { sourceYearId } : {}
      );
      toast.success(res?.message || `Started transport setup for ${selectedYear.label}`);
      notifyDataChanged('transport');
      await loadAllTransportData();
    } catch (err) {
      const msg = err?.message || 'Failed to start transport setup.';
      setStartError(msg);
      toast.error(msg);
    } finally {
      setStartingSetup(false);
    }
  };

  const handleApproveClick = async () => {
    if (!selectedYear?.id) return;
    const currentBlockers = yearOverview?.blockers || [];
    if (currentBlockers.length > 0) {
      setBlockersModalOpen(true);
      return;
    }
    setActionBusy(true);
    try {
      const res = await approveTransportYearSetup(selectedYear.id);
      toast.success(res?.message || `${selectedYear.label} transport setup approved.`);
      notifyDataChanged('transport');
      await loadAllTransportData();
    } catch (err) {
      toast.error(err?.message || 'Cannot approve setup while blockers remain.');
      await loadAllTransportData();
      setBlockersModalOpen(true);
    } finally {
      setActionBusy(false);
    }
  };

  const handleJumpToBlocker = (blocker) => {
    setBlockersModalOpen(false);
    if (blocker?.tab) setActiveTab(blocker.tab);
    setHighlightRowId(blocker?.rowId || null);
  };

  const handleReopenSubmit = async (e) => {
    e.preventDefault();
    if (!selectedYear?.id) return;
    if (!reopenReason.trim()) {
      toast.error('Please enter a reason to reopen setup.');
      return;
    }
    setActionBusy(true);
    try {
      await reopenTransportYearSetup(selectedYear.id, reopenReason.trim());
      toast.success('Setup reopened for editing.');
      setReopenModalOpen(false);
      setReopenReason('');
      notifyDataChanged('transport');
      await loadAllTransportData();
    } catch (err) {
      toast.error(err?.message || 'Failed to reopen setup.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleCancelSubmit = async (e) => {
    e.preventDefault();
    if (!selectedYear?.id) return;
    setActionBusy(true);
    try {
      await cancelTransportYearSetup(selectedYear.id, cancelReason.trim() || null);
      toast.success('Transport setup cancelled. No active year data was changed.');
      setCancelModalOpen(false);
      setCancelReason('');
      setActiveTab('routes');
      notifyDataChanged('transport');
      await loadAllTransportData();
    } catch (err) {
      toast.error(err?.message || 'Failed to cancel setup.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleGenerateCurrentYearInvoices = async () => {
    if (!selectedYear?.id) return;
    setGeneratingInvoices(true);
    try {
      const res = await generateTransportYearInvoices(selectedYear.id);
      const d = res?.data || res;
      toast.success(`Transport invoices synced: ${d?.created || 0} created, ${d?.updated || 0} updated`);
      notifyDataChanged('transport');
      const ov = await getTransportYearOverview(selectedYear.id);
      setCurrentYearOverview(ov?.data || ov || null);
    } catch (err) {
      toast.error(err?.message || 'Failed to generate transport invoices');
    } finally {
      setGeneratingInvoices(false);
    }
  };

  // Route Handlers
  const handleCreateRoute = async (e) => {
    e.preventDefault();
    if (isYearReadOnly) {
      toast.error('Setup is locked while approved or activated. Reopen setup to edit.');
      return;
    }
    if (newRoute.id && !canEditThisView) {
      toast.error("You do not have permission to edit transport routes.");
      return;
    }
    if (!newRoute.id && !canCreateThisView) {
      toast.error("You do not have permission to create transport routes.");
      return;
    }
    const routeName = (newRoute.name || '').trim();
    if (!routeName) {
      toast.error('Bus route name is required.');
      return;
    }
    const selectedVehicle = vehicles.find(v => v.id === newRoute.vehicleId);
    if (!selectedVehicle) {
      toast.error('Please select a bus number. Register the vehicle first in the Vehicle tab.');
      return;
    }
    const duplicateRoute = routes.some(
      r => r.id !== newRoute.id && r.vehicleId === selectedVehicle.id && (r.name || '').trim().toLowerCase() === routeName.toLowerCase()
    );
    if (duplicateRoute) {
      toast.error(`Bus ${selectedVehicle.registrationNumber} already has the route "${routeName}".`);
      return;
    }

    let cleanPhone = null;
    if (newRoute.driverPhone) {
      cleanPhone = newRoute.driverPhone;
      const phoneRegex = /^\d{10}$/;
      if (!phoneRegex.test(cleanPhone)) {
        toast.error("Driver phone must be exactly 10 digits (numbers only).");
        return;
      }
    }

    setCreating(true);

    try {
      const routePayload = {
        name: routeName,
        routeNumber: selectedVehicle.registrationNumber,
        vehicleId: selectedVehicle.id,
        driverName: newRoute.driverName || null,
        driverPhone: cleanPhone || null,
        // seats come from the registered vehicle
        capacity: Number(selectedVehicle.seatingCapacity) || 30
      };

      if (newRoute.id) {
        await adapter.updateRoute(newRoute.id, routePayload);
        toast.success("Bus route updated successfully!");
      } else {
        await adapter.createRoute(routePayload);
        toast.success("Bus route created successfully!");
      }

      notifyDataChanged('transport');
      setShowCreateModal(false);
      setNewRoute({ name: '', vehicleNumber: '', vehicleId: '', driverName: '', driverPhone: '', capacity: '', customData: {} });
      await loadAllTransportData();
    } catch (error) {
      console.error("Error saving route:", error);
      toast.error(error.message || "Failed to save route.");
    } finally {
      setCreating(false);
    }
  };

  const BUS_ASSIGNED_DELETE_ERROR =
    'Students are currently assigned to this bus. Please reassign them to another bus before deleting this record.';

  const getRouteAssignedCount = (route) =>
    Number(route?.assignedStudents?.length ?? route?._count?.students ?? 0);

  const handleDeleteRoute = async () => {
    if (!canDeleteThisView) {
      toast.error("You do not have permission to delete transport routes.");
      return;
    }
    if (!confirmDeleteState.id) return;
    const targetRoute = routes.find((r) => r.id === confirmDeleteState.id);
    if (targetRoute && getRouteAssignedCount(targetRoute) > 0) {
      toast.error(BUS_ASSIGNED_DELETE_ERROR);
      setConfirmDeleteState({ isOpen: false, id: null, name: '' });
      return;
    }
    try {
      await adapter.deleteRoute(confirmDeleteState.id);
      notifyDataChanged('transport');
      toast.success("Route deleted successfully");
      setConfirmDeleteState({ isOpen: false, id: null, name: '' });
      await loadAllTransportData();
    } catch (error) {
      console.error("Error deleting route:", error);
      setConfirmDeleteState({ isOpen: false, id: null, name: '' });
      toast.error(error?.message || "Failed to delete route");
    }
  };

  const handleUnassignStudent = async (routeId, studentId, assignmentId) => {
    if (!canEditThisView) {
      toast.error("You do not have permission to modify student assignments.");
      return;
    }
    if (!routeId || !studentId) return;
    try {
      await adapter.unassignRouteStudent(routeId, { studentId, assignmentId: assignmentId || studentId });

      if (selectedRouteToView) {
        setSelectedRouteToView(prev => ({
          ...prev,
          assignedStudents: prev.assignedStudents?.filter(id => id !== studentId) || []
        }));
      }

      notifyDataChanged('transport');
      toast.success("Student unassigned successfully");
      await loadAllTransportData();
    } catch (error) {
      console.error("Error unassigning student:", error);
      toast.error(error.message || "Failed to unassign student");
    }
  };

  // Helper to format route display name
  const getRouteName = (routeId) => {
    const route = routes.find(r => r.id === routeId);
    return route ? route.name : 'Unknown Route';
  };

  // Compliance date calculation helpers
  const getExpiryStatus = (dateStr) => {
    if (!dateStr) return 'active';
    const expiry = new Date(dateStr);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    if (expiry < today) return 'expired';

    const diffTime = expiry - today;
    const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
    if (diffDays <= 30) return 'expiring';
    return 'active';
  };

  const getVehicleComplianceStatus = (vehicle) => {
    const dates = [
      vehicle.fcExpiryDate,
      vehicle.insuranceExpiryDate,
      vehicle.permitExpiryDate,
      vehicle.roadTaxExpiryDate,
      vehicle.pollutionCertificateExpiryDate
    ];
    let hasExpired = false;
    let hasExpiring = false;
    for (const d of dates) {
      const status = getExpiryStatus(d);
      if (status === 'expired') hasExpired = true;
      if (status === 'expiring') hasExpiring = true;
    }
    if (hasExpired) return 'expired';
    if (hasExpiring) return 'expiring';
    return 'active';
  };

  // Vehicle KPIs
  const totalVehiclesCount = vehicles.length;
  const activeVehiclesCount = vehicles.filter(v => v.status === 'Active').length;
  const assignedVehiclesCount = vehicles.filter(v => v.assignedRouteIds && v.assignedRouteIds.length > 0).length;
  const unassignedVehiclesCount = vehicles.filter(v => !v.assignedRouteIds || v.assignedRouteIds.length === 0).length;
  const expiringVehiclesCount = vehicles.filter(v => getVehicleComplianceStatus(v) === 'expiring').length;
  const expiredVehiclesCount = vehicles.filter(v => getVehicleComplianceStatus(v) === 'expired').length;

  // Filtered vehicles
  const filteredVehicles = vehicles.filter(v => {
    const q = vehicleSearchQuery.trim().toLowerCase();
    const matchesSearch =
      (v.vehicleName || '').toLowerCase().includes(q) ||
      (v.vehicleModel || '').toLowerCase().includes(q) ||
      (v.registrationNumber || '').toLowerCase().includes(q) ||
      (v.vehicleCode || '').toLowerCase().includes(q);

    const matchesStatus = vehicleStatusFilter === 'all' || v.status === vehicleStatusFilter;

    const complianceStatus = getVehicleComplianceStatus(v);
    const matchesCompliance =
      vehicleComplianceFilter === 'all' ||
      complianceStatus === vehicleComplianceFilter;

    return matchesSearch && matchesStatus && matchesCompliance;
  });

  // Handle Save Vehicle
  const handleSaveVehicle = async (e) => {
    e.preventDefault();
    if (newVehicle.id && !hasEditPermission) {
      toast.error("You do not have permission to edit vehicles.");
      return;
    }
    if (!newVehicle.id && !hasCreatePermission) {
      toast.error("You do not have permission to register vehicles.");
      return;
    }

    // Vehicle Registration Number format validation
    const regError = validateVehicleRegistrationNumber(newVehicle.registrationNumber, true);
    if (regError) {
      setVehicleErrors(prev => ({ ...prev, registrationNumber: regError }));
      toast.error(regError);
      return;
    }

    // Capacity validation
    const parsedCapacity = parseInt(newVehicle.seatingCapacity, 10);
    if (isNaN(parsedCapacity) || parsedCapacity <= 0) {
      toast.error("Seating Capacity must be a positive integer.");
      return;
    }

    // Reg No uniqueness check
    const regNo = (newVehicle.registrationNumber || '').trim().toUpperCase();
    const isDuplicate = vehicles.some(
      v => v.id !== newVehicle.id && (v.registrationNumber || '').trim().toUpperCase() === regNo
    );
    if (isDuplicate) {
      const dupError = `Vehicle Registration Number "${regNo}" already exists in the system.`;
      setVehicleErrors(prev => ({ ...prev, registrationNumber: dupError }));
      toast.error(dupError);
      return;
    }

    setSavingVehicle(true);
    try {
      const payload = {
        registrationNumber: regNo,
        model: newVehicle.vehicleModel || newVehicle.model || null,
        capacity: parsedCapacity,
        fitnessExpiry: newVehicle.fcExpiryDate || null,
        insuranceExpiry: newVehicle.insuranceExpiryDate || null,
        pollutionExpiry: newVehicle.pollutionCertificateExpiryDate || null,
        status: newVehicle.status || 'Active',
        customData: (() => {
          const { assignedRouteIds: _stale, ...rest } = newVehicle.customData || {};
          return {
            ...rest,
            vehicleName: newVehicle.vehicleName || null,
            vehicleCode: (newVehicle.vehicleCode || '').trim() || null,
            permitExpiryDate: newVehicle.permitExpiryDate || null,
            roadTaxExpiryDate: newVehicle.roadTaxExpiryDate || null
          };
        })()
      };

      const previousRouteIds = newVehicle.id
        ? (vehicles.find(v => v.id === newVehicle.id)?.assignedRouteIds || [])
        : [];

      let savedVehicleId = newVehicle.id;
      if (newVehicle.id) {
        await updateVehicle(newVehicle.id, payload);
      } else {
        const res = await createVehicle(payload);
        savedVehicleId = res?.data?.id;
      }

      const selectedRouteIds = newVehicle.assignedRouteIds || [];
      const toAssign = selectedRouteIds.filter(id => !previousRouteIds.includes(id));
      const toUnassign = previousRouteIds.filter(id => !selectedRouteIds.includes(id));

      let routeSyncFailed = false;
      if (!adapter.isYearMode && savedVehicleId) {
        const results = await Promise.allSettled([
          ...toAssign.map(id => updateRoute(id, { vehicleId: savedVehicleId })),
          ...toUnassign.map(id => updateRoute(id, { vehicleId: null }))
        ]);
        routeSyncFailed = results.some(r => r.status === 'rejected');
      } else if (!adapter.isYearMode && selectedRouteIds.length > 0) {
        routeSyncFailed = true;
      }

      if (routeSyncFailed) {
        toast.error('Vehicle saved, but some route assignments failed.');
      } else {
        toast.success(newVehicle.id ? 'Vehicle updated successfully!' : 'Vehicle registered successfully!');
      }

      notifyDataChanged('transport');
      setVehicleErrors({});
      setShowVehicleModal(false);
      await loadAllTransportData();
    } catch (err) {
      console.error(err);
      toast.error(err.message || 'Failed to save vehicle details.');
    } finally {
      setSavingVehicle(false);
    }
  };

  // Handle Delete Vehicle
  const handleDeleteVehicle = async () => {
    if (!hasDeletePermission) {
      toast.error("You do not have permission to delete vehicles.");
      return;
    }
    if (!vehicleConfirmDeleteState.id) return;
    const hasAssignedStudents = routes.some(
      (r) => r.vehicleId === vehicleConfirmDeleteState.id && getRouteAssignedCount(r) > 0
    );
    if (hasAssignedStudents) {
      toast.error(BUS_ASSIGNED_DELETE_ERROR);
      setVehicleConfirmDeleteState({ isOpen: false, id: null, name: '' });
      return;
    }
    try {
      await deleteVehicle(vehicleConfirmDeleteState.id);
      notifyDataChanged('transport');
      toast.success("Vehicle deleted successfully");
      setVehicleConfirmDeleteState({ isOpen: false, id: null, name: '' });
      await loadAllTransportData();
    } catch (error) {
      console.error("Error deleting vehicle:", error);
      setVehicleConfirmDeleteState({ isOpen: false, id: null, name: '' });
      toast.error(error?.message || "Failed to delete vehicle");
    }
  };

  // Student list export for one route (Excel / PDF)
  const exportRouteStudents = (route, type) => {
    const rows = assignmentRows
      .filter(a => a.transportRouteId === route.id)
      .map((a, i) => [
        i + 1,
        a.admissionNumber || '',
        `${a.firstName || ''} ${a.lastName || ''}`.trim(),
        a.parents?.[0]?.parent?.phone || '',
        a.class?.name || '',
        a.section?.name || '',
        a.busStop?.stopName || a.pickupStop?.stopName || '',
        a.busStop?.slabName || '',
        a.travelMode || '',
        formatDisplayDate(a.transportEffectFrom)
      ]);
    if (rows.length === 0) {
      toast.error('No students are mapped to this route yet.');
      return;
    }
    const headers = ['S.No', 'Admission No', 'Student Name', 'Mobile No', 'Class', 'Section', 'Stop Name', 'Distance (KM)', 'Travel Mode', 'Effect From'];
    const base = `Route_${route.name}_${route.vehicleNumber}_Students`;
    if (type === 'excel') exportRowsToExcel(base, headers, rows, route.name, `BUS ROUTE LIST - ${route.name}`);
    else exportRowsToPdf(base, `Student List - ${route.name} (${route.vehicleName ? `${route.vehicleName} - ` : ''}${route.vehicleNumber})`, headers, rows);
  };

  // "BUS ROUTE LIST - VAN 1": one-click report of the students on a bus, with the school header
  const downloadRouteList = (route, type) => {
    const students = assignmentRows.filter(a => a.transportRouteId === route.id);
    if (students.length === 0) {
      toast.error(`No students are mapped to ${route.name} yet.`);
      return;
    }
    const rows = students.map((a, i) => [
      i + 1,
      `${a.firstName || ''} ${a.lastName || ''}`.trim(),
      a.admissionNumber || '',
      a.class?.name || '',
      a.section?.name || '',
      a.parents?.[0]?.parent?.phone || '',
      a.busStop?.stopName || a.pickupStop?.stopName || '',
      a.busStop?.slabName || ''
    ]);
    exportReportWithHeader(type, {
      fileName: `BusRoute_${route.name}`,
      schoolName: schoolInfo.name,
      address: schoolInfo.address,
      title: `BUS ROUTE LIST - ${route.name}${route.vehicleName ? ` (${route.vehicleName})` : ''}`,
      academicYear: selectedYear?.label || schoolInfo.academicYear,
      headers: ['SL. NO.', 'STUDENT NAME', 'ADM NO', 'CLASS', 'SEC', 'MOBILE', 'STOP', 'DISTANCE (KM)'],
      rows
    });
  };

  // Bus routes table: search + export
  const filteredRoutes = routes.filter(r => {
    const q = routeSearch.trim().toLowerCase();
    if (!q) return true;
    return [r.name, r.vehicleNumber, r.vehicleName, r.driverName].some(v => (v || '').toLowerCase().includes(q));
  });

  const exportRoutesList = (type) => {
    const headers = ['S.No', 'Vehicle Name', 'Bus Route Name', 'Bus Number', 'Driver Name', 'Driver Phone', 'Students', 'Seats'];
    const rows = filteredRoutes.map((r, i) => [
      i + 1, r.vehicleName || '', r.name, r.vehicleId ? r.vehicleNumber : '', r.driverName || '', r.driverPhone || '', r.assignedStudents?.length || 0, r.capacity
    ]);
    if (type === 'excel') exportRowsToExcel('Bus_Routes', headers, rows, 'Bus Routes', 'BUS ROUTE LIST');
    else exportRowsToPdf('Bus_Routes', 'Bus Routes', headers, rows);
  };

  if (loading || loadingVehicles) {
    return (
      <div className="flex justify-center items-center h-[80vh]">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary-600 border-t-transparent"></div>
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-8 max-w-7xl mx-auto min-w-0 pb-24">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center mb-8 gap-4 w-full">
        <div className="min-w-0">
          <h1 className="text-3xl font-bold text-slate-900 dark:text-white truncate">Transport Management</h1>
          <p className="text-slate-500 dark:text-slate-400 mt-1">Register vehicles, assign bus routes, add bus stops and fees, and map students to buses.</p>
        </div>

        {/* Actions based on active tab */}
        {((canCreateThisView && activeTab === 'routes' && (isCurrentYearView || hasActiveYearSetup)) || (hasCreatePermission && activeTab === 'vehicles')) && (
          <div className="w-full sm:w-auto">
            {canCreateThisView && activeTab === 'routes' && (isCurrentYearView || hasActiveYearSetup) && (
              <button
                onClick={() => {
                  if (vehicles.length === 0) {
                    toast.error('Register a vehicle first, then add the bus route.');
                    setActiveTab('vehicles');
                    return;
                  }
                  setNewRoute({ name: '', vehicleNumber: '', vehicleId: '', driverName: '', driverPhone: '', capacity: '', customData: {} });
                  setShowCreateModal(true);
                }}
                className="w-full sm:w-auto px-4 py-2.5 bg-primary-600 text-white rounded-xl font-semibold shadow-sm flex items-center justify-center gap-2 hover:bg-primary-700 transition-colors"
              >
                <Plus size={18} /> Add Bus Route
              </button>
            )}
            {hasCreatePermission && activeTab === 'vehicles' && (
              <button
                onClick={() => {
                  setNewVehicle({
                    vehicleName: '',
                    vehicleModel: '',
                    vehicleCode: '',
                    registrationNumber: '',
                    seatingCapacity: '',
                    assignedRouteIds: [],
                    fcExpiryDate: '',
                    insuranceExpiryDate: '',
                    permitExpiryDate: '',
                    roadTaxExpiryDate: '',
                    pollutionCertificateExpiryDate: '',
                    status: 'Active'
                  });
                  setVehicleErrors({});
                  setShowVehicleModal(true);
                }}
                className="w-full sm:w-auto px-4 py-2.5 bg-primary-600 text-white rounded-xl font-semibold shadow-sm flex items-center justify-center gap-2 hover:bg-primary-700 transition-colors"
              >
                <Plus size={18} /> Add Vehicle
              </button>
            )}
          </div>
        )}
      </div>

      {/* Optional billing action banner on an ACTIVATED current year */}
      {isCurrentYearView && currentYearOverview?.canGenerateInvoices && hasEditPermission && (
        <div className="mb-6 p-4 rounded-2xl border border-emerald-200 bg-emerald-50/70 dark:bg-emerald-950/30 flex flex-wrap justify-between items-center gap-3">
          <div className="text-sm text-emerald-900 dark:text-emerald-200">
            <strong>{selectedYear?.label} Transport Setup Activated:</strong>{' '}
            {currentYearOverview.counts?.assignmentsApproved || 0} approved student(s),{' '}
            {currentYearOverview.counts?.billedInvoicesCount || 0} transport invoice(s) generated.
          </div>
          <button
            type="button"
            disabled={generatingInvoices}
            onClick={handleGenerateCurrentYearInvoices}
            className={primaryBtn}
          >
            <IndianRupee size={16} /> Generate / Sync Year Invoices
          </button>
        </div>
      )}

      {/* Non-Current Year Overview Error State */}
      {!isCurrentYearView && overviewError && (
        <div className={`${cardCls} p-6 mb-6 border-red-200 bg-red-50/60 dark:bg-red-950/20 flex flex-wrap items-center justify-between gap-4`}>
          <div className="flex items-start gap-3">
            <AlertTriangle className="text-red-600 shrink-0 mt-0.5" size={20} />
            <div>
              <p className="font-bold text-red-900 dark:text-red-200">
                Unable to load Transport setup for {selectedYear?.label}
              </p>
              <p className="text-sm text-red-700 dark:text-red-300 mt-0.5">{overviewError}</p>
            </div>
          </div>
          <button type="button" onClick={loadAllTransportData} className={ghostBtn}>
            Retry
          </button>
        </div>
      )}

      {/* Upcoming Year Start Card (no setup started yet) */}
      {!isCurrentYearView && !overviewError && yearOverview && !hasActiveYearSetup && !isClosedYear && (
        <div className={`${cardCls} p-6 sm:p-8 mb-6 max-w-3xl`}>
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full text-xs font-bold bg-primary-50 text-primary-700 border border-primary-200 mb-3">
            <Calendar size={14} /> Upcoming Year Setup
          </div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white">
            {yearOverview.preview?.sourceYearLabel
              ? `Set up transport for ${selectedYear?.label} by copying from ${yearOverview.preview.sourceYearLabel}`
              : `Set up transport for ${selectedYear?.label}`}
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1.5">
            {yearOverview.preview?.sourceYearLabel
              ? `Creates an independent draft copy for ${selectedYear?.label} without modifying ${yearOverview.preview.sourceYearLabel} or billing students yet.`
              : `No previous year configuration was found. Start a fresh draft setup for ${selectedYear?.label}.`}
          </p>

          {(yearOverview.preview?.sourceYears?.length || 0) > 1 && (
            <div className="mt-4 max-w-xs">
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                Copy data from
              </label>
              <select
                value={sourceYearId || yearOverview.preview?.sourceYearId || ''}
                onChange={(e) => setSourceYearId(e.target.value)}
                className={inputCls}
              >
                {yearOverview.preview.sourceYears.map((sy) => (
                  <option key={sy.id} value={sy.id}>
                    {sy.label} ({sy.status})
                  </option>
                ))}
              </select>
            </div>
          )}

          {yearOverview.preview?.counts && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-5">
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-100 dark:border-slate-700">
                <span className="text-xs font-semibold text-slate-500 dark:text-slate-400 block">Routes</span>
                <span className="text-lg font-extrabold text-slate-900 dark:text-white">{yearOverview.preview.counts.routes ?? 0}</span>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-100 dark:border-slate-700">
                <span className="text-xs font-semibold text-slate-500 dark:text-slate-400 block">Stop links</span>
                <span className="text-lg font-extrabold text-slate-900 dark:text-white">{yearOverview.preview.counts.stopLinks ?? 0}</span>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-100 dark:border-slate-700">
                <span className="text-xs font-semibold text-slate-500 dark:text-slate-400 block">Fee rows</span>
                <span className="text-lg font-extrabold text-slate-900 dark:text-white">{yearOverview.preview.counts.feeRows ?? 0}</span>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-100 dark:border-slate-700">
                <span className="text-xs font-semibold text-slate-500 dark:text-slate-400 block">Eligible students</span>
                <span className="text-lg font-extrabold text-slate-900 dark:text-white">{yearOverview.preview.counts.eligibleStudents ?? 0}</span>
              </div>
            </div>
          )}

          {startError && (
            <div className="mt-4 p-3 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700 flex items-center gap-2">
              <AlertTriangle size={16} className="shrink-0" />
              <span>{startError}</span>
            </div>
          )}

          <div className="mt-6 flex flex-wrap items-center gap-3">
            {hasCreatePermission ? (
              <button
                type="button"
                disabled={startingSetup}
                onClick={handleStartSetup}
                className={primaryBtn}
              >
                <Plus size={16} />
                {startingSetup ? 'Starting setup...' : 'Start setup'}
              </button>
            ) : (
              <span className="text-xs text-slate-500">You need transport creation permission to start year setup.</span>
            )}
          </div>
        </div>
      )}

      {/* Slim Status Bar for Non-Current Years with Active Setup or Closed Past Year */}
      {!isCurrentYearView && !overviewError && (hasActiveYearSetup || isClosedYear) && (
        <div className={`${cardCls} p-4 mb-5 flex flex-wrap items-center justify-between gap-3`}>
          <div className="flex flex-wrap items-center gap-3">
            <span className="font-bold text-slate-900 dark:text-white text-sm">{selectedYear?.label}</span>
            <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold border ${
              yearStatus === 'ACTIVATED'
                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                : yearStatus === 'APPROVED'
                  ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
                  : yearStatus === 'DRAFT'
                    ? 'bg-amber-50 text-amber-700 border-amber-200'
                    : 'bg-slate-100 text-slate-600 border-slate-200'
            }`}>
              {isYearReadOnly && <Lock size={12} />}
              {yearStatus}
            </span>
            {yearOverview?.counts && (
              <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600 dark:text-slate-300">
                <span>Routes: <b>{yearOverview.counts.routes ?? routes.length}</b></span>
                <span>Stops: <b>{yearOverview.counts.stopLinks ?? 0}</b></span>
                <span>Fees ready: <b>{yearOverview.counts.feesConfirmed ?? 0}/{(yearOverview.counts.feesConfirmed ?? 0) + (yearOverview.counts.feesDraft ?? 0)}</b></span>
                <span>Students approved: <b>{yearOverview.counts.assignmentsApproved ?? 0}/{(yearOverview.counts.assignmentsApproved ?? 0) + (yearOverview.counts.assignmentsProposed ?? 0)}</b></span>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {yearStatus === 'DRAFT' && hasEditPermission && !isClosedYear && (
              <button
                type="button"
                disabled={actionBusy}
                onClick={handleApproveClick}
                className={primaryBtn}
              >
                <CheckCircle2 size={15} /> Approve setup
                {(yearOverview?.blockers?.length || 0) > 0 && (
                  <span className="ml-1 px-1.5 py-0.2 rounded-full text-[11px] bg-white/20">
                    {yearOverview.blockers.length}
                  </span>
                )}
              </button>
            )}
            {yearStatus === 'APPROVED' && hasEditPermission && !isClosedYear && (
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => setReopenModalOpen(true)}
                className={ghostBtn}
              >
                <RotateCcw size={15} /> Reopen
              </button>
            )}
            {(yearStatus === 'DRAFT' || yearStatus === 'APPROVED') && hasDeletePermission && !isClosedYear && (
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => setCancelModalOpen(true)}
                className="px-3 py-2 rounded-xl text-xs font-bold text-red-600 border border-red-200 hover:bg-red-50 inline-flex items-center gap-1.5"
              >
                <Ban size={14} /> Cancel setup
              </button>
            )}
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled
                title={`Available once ${selectedYear?.label || 'this year'} becomes the current academic year`}
                className="px-3 py-2 rounded-xl text-xs font-bold bg-slate-100 dark:bg-slate-800 text-slate-400 border border-slate-200 dark:border-slate-700 cursor-not-allowed inline-flex items-center gap-1.5"
              >
                <IndianRupee size={14} /> Generate invoices
              </button>
              <span className="text-[11px] text-slate-400 hidden lg:inline">
                Available once {selectedYear?.label} becomes current
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Same 5 Tabs for Current Year and Any Year with Setup (or Vehicle-only fallback before setup) */}
      {(isCurrentYearView || hasActiveYearSetup || isClosedYear || !overviewError) && (
        <div className="flex items-center gap-2 mb-6 border-b border-slate-200 dark:border-slate-700 pb-3 overflow-x-auto w-full custom-scrollbar">
          {(isCurrentYearView || hasActiveYearSetup || isClosedYear) && (
            <>
              <button
                type="button"
                onClick={() => setActiveTab('routes')}
                className={`flex items-center gap-2.5 px-5 py-2.5 rounded-xl font-bold text-sm whitespace-nowrap transition-all ${activeTab === 'routes'
                  ? 'bg-primary-600 text-white shadow-md shadow-primary-500/20'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
                  }`}
              >
                <Navigation size={18} />
                <span>Bus Route</span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('stops')}
                className={`flex items-center gap-2.5 px-5 py-2.5 rounded-xl font-bold text-sm whitespace-nowrap transition-all ${activeTab === 'stops'
                  ? 'bg-primary-600 text-white shadow-md shadow-primary-500/20'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
                  }`}
              >
                <MapPin size={18} />
                <span>Bus Stop</span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('fees')}
                className={`flex items-center gap-2.5 px-5 py-2.5 rounded-xl font-bold text-sm whitespace-nowrap transition-all ${activeTab === 'fees'
                  ? 'bg-primary-600 text-white shadow-md shadow-primary-500/20'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
                  }`}
              >
                <IndianRupee size={18} />
                <span>Bus Fee Entry</span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('assignments')}
                className={`flex items-center gap-2.5 px-5 py-2.5 rounded-xl font-bold text-sm whitespace-nowrap transition-all ${activeTab === 'assignments'
                  ? 'bg-primary-600 text-white shadow-md shadow-primary-500/20'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
                  }`}
              >
                <Users size={18} />
                <span>Manage Transport Students</span>
              </button>
            </>
          )}

          <button
            type="button"
            onClick={() => setActiveTab('vehicles')}
            className={`flex items-center gap-2.5 px-5 py-2.5 rounded-xl font-bold text-sm whitespace-nowrap transition-all ${activeTab === 'vehicles'
              ? 'bg-primary-600 text-white shadow-md shadow-primary-500/20'
              : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
              }`}
          >
            <Bus size={18} />
            <span>Vehicle</span>
          </button>
        </div>
      )}

      {/* -------------------- TAB 1: BUS ROUTES -------------------- */}
      {(isCurrentYearView || hasActiveYearSetup || isClosedYear) && activeTab === 'routes' && (
        <div className="space-y-6">
          <div className={`${cardCls} flex flex-col md:flex-row justify-between items-center gap-4 p-4`}>
            <div className="relative w-full md:max-w-md">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" size={18} />
              <input
                type="text"
                placeholder="Search bus route, bus number, driver..."
                value={routeSearch}
                onChange={(e) => setRouteSearch(e.target.value)}
                className="w-full pl-10 pr-4 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl focus:outline-none focus:ring-2 focus:ring-primary-500 text-sm"
              />
            </div>
            <ExportButtons
              disabled={filteredRoutes.length === 0}
              onExcel={() => exportRoutesList('excel')}
              onPdf={() => exportRoutesList('pdf')}
            />
          </div>

          <div className={`${cardCls} overflow-hidden`}>
            <div className="overflow-x-auto w-full min-w-0">
              <table className="w-full text-left border-collapse min-w-max">
                <thead>
                  <tr className={theadRowCls}>
                    <th className={thCls}>S.No</th>
                    <th className={thCls}>Vehicle Name</th>
                    <th className={thCls}>Bus Route Name</th>
                    <th className={thCls}>Bus Number</th>
                    <th className={thCls}>Driver</th>
                    <th className={thCls}>Students / Seats</th>
                    <th className={thCls}>Student List</th>
                    <th className={`${thCls} text-right`}>Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm text-slate-600 dark:text-slate-300 font-medium">
                  {filteredRoutes.length === 0 ? (
                    <tr>
                      <td colSpan="8">
                        <EmptyState
                          icon={Bus}
                          title="No Bus Routes Found"
                          text={routes.length === 0 ? 'Register a vehicle first, then use "Add Bus Route" to assign a route to it.' : 'No bus route matches your search.'}
                        />
                      </td>
                    </tr>
                  ) : (
                    filteredRoutes.map((route, i) => {
                      const count = route.assignedStudents?.length || 0;
                      const isFull = count >= route.capacity;
                      const isHighlighted = Boolean(highlightRowId && highlightRowId === route.id);
                      return (
                        <tr
                          key={route.id}
                          className={`hover:bg-slate-50/50 dark:hover:bg-slate-800/40 transition-colors ${isHighlighted ? 'bg-amber-50/80 dark:bg-amber-950/30 ring-2 ring-amber-400' : ''}`}
                        >
                          <td className={tdCls}>{i + 1}</td>
                          <td className={`${tdCls} font-semibold text-slate-800 dark:text-slate-100`}>{route.vehicleName || '-'}</td>
                          <td className={`${tdCls} font-bold text-slate-900 dark:text-white`}>{route.name}</td>
                          <td className={`${tdCls} font-mono text-xs font-bold`}>
                            {route.vehicleId ? route.vehicleNumber : <span className="text-amber-600 font-sans font-semibold">No bus assigned</span>}
                          </td>
                          <td className={tdCls}>
                            <p>{route.driverName || '-'}</p>
                            {route.driverPhone ? <p className="text-xs text-slate-400 flex items-center gap-1"><Phone size={10} /> {route.driverPhone}</p> : null}
                          </td>
                          <td className={`${tdCls} font-bold ${isFull ? 'text-red-600' : ''}`}>{count} / {route.capacity}</td>
                          <td className={tdCls}>
                            <button
                              type="button"
                              onClick={() => { setSelectedRouteToView(route); setShowViewModal(true); }}
                              className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-primary-700 hover:bg-primary-50 dark:hover:bg-slate-800 transition-colors"
                              title="View students on this bus"
                            >
                              <Users size={16} /> <span className="text-xs font-bold">{count}</span>
                            </button>
                          </td>
                          <td className={`${tdCls} text-right whitespace-nowrap`}>
                            <button
                              type="button"
                              onClick={() => downloadRouteList(route, 'excel')}
                              className="p-1.5 text-green-600 hover:text-green-700 hover:bg-green-50 dark:hover:bg-slate-800 rounded-lg transition-colors"
                              title={`Download ${route.name} student list (Excel)`}
                            >
                              <FileSpreadsheet size={18} />
                            </button>
                            <button
                              type="button"
                              onClick={() => downloadRouteList(route, 'pdf')}
                              className="p-1.5 text-red-500 hover:text-red-600 hover:bg-red-50 dark:hover:bg-slate-800 rounded-lg transition-colors"
                              title={`Download ${route.name} student list (PDF)`}
                            >
                              <FileText size={18} />
                            </button>
                            {canEditThisView && (
                              <button
                                type="button"
                                onClick={() => { setNewRoute(route); setShowCreateModal(true); }}
                                className="p-1.5 text-slate-400 hover:text-primary-600 hover:bg-primary-50 dark:hover:bg-slate-800 rounded-lg transition-colors"
                                title="Edit Bus Route"
                              >
                                <Edit size={18} />
                              </button>
                            )}
                            {canDeleteThisView && (
                              <button
                                type="button"
                                onClick={() => {
                                  if (count > 0) {
                                    toast.error(BUS_ASSIGNED_DELETE_ERROR);
                                    return;
                                  }
                                  setConfirmDeleteState({ isOpen: true, id: route.id, name: route.name });
                                }}
                                className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-slate-800 rounded-lg transition-colors"
                                title="Delete Bus Route"
                              >
                                <Trash2 size={18} />
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
            <div className="px-4 py-3 text-xs text-slate-500 dark:text-slate-400 border-t border-slate-100 dark:border-slate-800">
              Showing {filteredRoutes.length} of {routes.length} entries
            </div>
          </div>
        </div>
      )}

      {/* -------------------- TAB 2: VEHICLE MANAGEMENT -------------------- */}
      {activeTab === 'vehicles' && (
        <div className="space-y-6">
          {!isCurrentYearView && (
            <div className="p-3.5 rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 text-xs text-slate-600 dark:text-slate-300 flex items-center gap-2">
              <Bus size={16} className="text-primary-600 shrink-0" />
              <span>Vehicles are shared across all academic years. Adding or editing a vehicle here updates the shared fleet.</span>
            </div>
          )}
          {/* Vehicle Dashboard Metrics */}
          <div className="grid grid-cols-2 lg:grid-cols-6 gap-4">
            <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-200 dark:border-slate-700 shadow-sm flex flex-col justify-between">
              <span className="text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider">Total</span>
              <span className="text-2xl font-black text-slate-800 dark:text-slate-100 mt-2">{totalVehiclesCount}</span>
            </div>
            <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-200 dark:border-slate-700 shadow-sm flex flex-col justify-between">
              <span className="text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider">Active</span>
              <span className="text-2xl font-black text-green-600 mt-2">{activeVehiclesCount}</span>
            </div>
            <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-200 dark:border-slate-700 shadow-sm flex flex-col justify-between">
              <span className="text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider">Assigned</span>
              <span className="text-2xl font-black text-primary-600 mt-2">{assignedVehiclesCount}</span>
            </div>
            <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-200 dark:border-slate-700 shadow-sm flex flex-col justify-between">
              <span className="text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider">Unassigned</span>
              <span className="text-2xl font-black text-amber-600 mt-2">{unassignedVehiclesCount}</span>
            </div>
            <div className="bg-amber-50 p-4 rounded-2xl border border-amber-200 shadow-sm flex flex-col justify-between">
              <span className="text-xs font-bold text-amber-600 uppercase tracking-wider">Expiring (30d)</span>
              <span className="text-2xl font-black text-amber-700 mt-2">{expiringVehiclesCount}</span>
            </div>
            <div className="bg-red-50 p-4 rounded-2xl border border-red-200 shadow-sm flex flex-col justify-between">
              <span className="text-xs font-bold text-red-600 uppercase tracking-wider">Expired Docs</span>
              <span className="text-2xl font-black text-red-700 mt-2">{expiredVehiclesCount}</span>
            </div>
          </div>

          {/* Filters Bar */}
          <div className="flex flex-col md:flex-row gap-4 justify-between items-center bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-200 dark:border-slate-700 shadow-sm">
            <div className="relative w-full md:max-w-sm">
              <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 dark:text-slate-300">
                <Search size={18} />
              </span>
              <input
                type="text"
                placeholder="Search vehicles..."
                value={vehicleSearchQuery}
                onChange={(e) => setVehicleSearchQuery(e.target.value)}
                className="w-full pl-10 pr-4 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent text-sm transition-all"
              />
            </div>
            <div className="flex flex-wrap items-center gap-3 w-full md:w-auto">
              <div className="flex items-center gap-2 text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider">
                <Filter size={14} /> Filters:
              </div>
              <select
                value={vehicleStatusFilter}
                onChange={(e) => setVehicleStatusFilter(e.target.value)}
                className="px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-sm font-medium text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-primary-500 cursor-pointer"
              >
                <option value="all">All Statuses</option>
                <option value="Active">Active Only</option>
                <option value="Inactive">Inactive Only</option>
              </select>
              <select
                value={vehicleComplianceFilter}
                onChange={(e) => setVehicleComplianceFilter(e.target.value)}
                className="px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-sm font-medium text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-primary-500 cursor-pointer"
              >
                <option value="all">All Compliance Statuses</option>
                <option value="active">Documents Active</option>
                <option value="expiring">Expiring Soon (30 days)</option>
                <option value="expired">Has Expired Documents</option>
              </select>
            </div>
          </div>

          {/* Vehicles Table */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-700 shadow-sm overflow-hidden">
            <div className="overflow-x-auto w-full min-w-0">
              <table className="w-full text-left border-collapse min-w-max">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-800/50 text-slate-400 dark:text-slate-300 text-xs font-semibold uppercase tracking-wider">
                    <th className="py-4 px-6">Vehicle Details</th>
                    <th className="py-4 px-6">Registration No</th>
                    <th className="py-4 px-6">Capacity</th>
                    <th className="py-4 px-6">Compliance Status</th>
                    <th className="py-4 px-6">Assigned Route(s)</th>
                    <th className="py-4 px-6">Status</th>
                    <th className="py-4 px-6 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm text-slate-600 dark:text-slate-300 font-medium">
                  {filteredVehicles.length === 0 ? (
                    <tr>
                      <td colSpan="7" className="py-12 text-center text-slate-400 dark:text-slate-300">
                        <Bus size={40} className="mx-auto mb-2 text-slate-300" />
                        <p className="font-semibold text-slate-700 dark:text-slate-200">No vehicles found matching filters</p>
                      </td>
                    </tr>
                  ) : (
                    filteredVehicles.map(vehicle => {
                      const complianceStatus = getVehicleComplianceStatus(vehicle);
                      return (
                        <tr key={vehicle.id} className="hover:bg-slate-50/50 transition-colors">
                          <td className="py-4 px-6">
                            <div>
                              <p className="font-bold text-slate-900 dark:text-white">{vehicle.vehicleName}</p>
                              <p className="text-xs text-slate-400 dark:text-slate-300 mt-0.5">{vehicle.vehicleModel}</p>
                              {vehicle.vehicleCode && (
                                <p className="text-xs font-mono text-slate-500 dark:text-slate-400 mt-0.5">Code: {vehicle.vehicleCode}</p>
                              )}
                            </div>
                          </td>
                          <td className="py-4 px-6 font-mono font-bold uppercase tracking-wide text-slate-700 dark:text-slate-200">
                            {vehicle.registrationNumber}
                          </td>
                          <td className="py-4 px-6 font-semibold text-slate-800 dark:text-slate-100">
                            {vehicle.seatingCapacity} seats
                          </td>
                          <td className="py-4 px-6">
                            {complianceStatus === 'expired' ? (
                              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-black bg-red-100 text-red-700 border border-red-200">
                                <ShieldAlert size={14} /> Expired Docs
                              </span>
                            ) : complianceStatus === 'expiring' ? (
                              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-black bg-amber-100 text-amber-700 border border-amber-200">
                                <AlertTriangle size={14} /> Expiring (30d)
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-black bg-green-100 text-green-700 border border-green-200">
                                <CheckCircle2 size={14} /> All Compliant
                              </span>
                            )}
                          </td>
                          <td className="py-4 px-6">
                            <div className="flex flex-wrap gap-1.5 max-w-[200px]">
                              {vehicle.assignedRouteIds && vehicle.assignedRouteIds.length > 0 ? (
                                vehicle.assignedRouteIds.map(rid => (
                                  <span key={rid} className="px-2 py-0.5 bg-slate-100 dark:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded-md text-xs font-bold text-slate-600 dark:text-slate-300">
                                    {getRouteName(rid)}
                                  </span>
                                ))
                              ) : (
                                <span className="text-xs text-slate-400 dark:text-slate-300 italic font-medium">None assigned</span>
                              )}
                            </div>
                          </td>
                          <td className="py-4 px-6">
                            <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold ${vehicle.status === 'Active' ? 'bg-green-100 text-green-800' : 'bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-300'
                              }`}>
                              {vehicle.status}
                            </span>
                          </td>
                          <td className="py-4 px-6 text-right">
                            <div className="flex justify-end gap-2">
                              <button
                                onClick={() => { setSelectedVehicleToView(vehicle); setShowViewVehicleModal(true); }}
                                className="p-1.5 text-slate-400 dark:text-slate-300 hover:text-indigo-600 hover:bg-indigo-50 dark:hover:bg-slate-800 rounded-lg transition-colors"
                                title="View Details"
                              >
                                <Eye size={18} />
                              </button>
                              {hasEditPermission && (
                                <button
                                  onClick={() => { setNewVehicle(vehicle); setVehicleErrors({}); setShowVehicleModal(true); }}
                                  className="p-1.5 text-slate-400 dark:text-slate-300 hover:text-primary-600 hover:bg-primary-50 dark:hover:bg-slate-800 rounded-lg transition-colors"
                                  title="Edit Vehicle"
                                >
                                  <Edit size={18} />
                                </button>
                              )}
                              {hasDeletePermission && (
                                <button
                                  onClick={() => {
                                    const hasAssignedStudents = routes.some(
                                      (r) => r.vehicleId === vehicle.id && getRouteAssignedCount(r) > 0
                                    );
                                    if (hasAssignedStudents) {
                                      toast.error(BUS_ASSIGNED_DELETE_ERROR);
                                      return;
                                    }
                                    setVehicleConfirmDeleteState({ isOpen: true, id: vehicle.id, name: vehicle.vehicleName || vehicle.registrationNumber });
                                  }}
                                  className="p-1.5 text-slate-400 dark:text-slate-300 hover:text-red-600 hover:bg-red-50 dark:hover:bg-slate-800 rounded-lg transition-colors"
                                  title="Delete Vehicle"
                                >
                                  <Trash2 size={18} />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* -------------------- TAB: BUS STOP -------------------- */}
      {(isCurrentYearView || hasActiveYearSetup || isClosedYear) && activeTab === 'stops' && (
        <BusStopTab
          routes={routes}
          adapter={isCurrentYearView ? null : adapter}
          readOnly={isYearReadOnly}
          highlightRowId={highlightRowId}
          canCreate={canCreateThisView}
          canEdit={canEditThisView}
          canDelete={canDeleteThisView}
          onChanged={loadAllTransportData}
        />
      )}

      {/* -------------------- TAB: BUS FEE ENTRY -------------------- */}
      {(isCurrentYearView || hasActiveYearSetup || isClosedYear) && activeTab === 'fees' && (
        <BusFeeTab
          adapter={isCurrentYearView ? null : adapter}
          readOnly={isYearReadOnly}
          highlightRowId={highlightRowId}
          canCreate={canCreateThisView}
          canEdit={canEditThisView}
          canDelete={canDeleteThisView}
          onChanged={loadAllTransportData}
        />
      )}

      {/* -------------------- TAB: MANAGE TRANSPORT STUDENTS -------------------- */}
      {(isCurrentYearView || hasActiveYearSetup || isClosedYear) && activeTab === 'assignments' && (
        <StudentMappingTab
          routes={routes}
          adapter={isCurrentYearView ? null : adapter}
          readOnly={isYearReadOnly}
          yearLabel={selectedYear?.label || ''}
          defaultEffectFrom={selectedYear?.startDate ? String(selectedYear.startDate).slice(0, 10) : ''}
          highlightRowId={highlightRowId}
          canCreate={canCreateThisView}
          canEdit={canEditThisView}
          canDelete={canDeleteThisView}
          preset={mappingPreset}
          onPresetUsed={() => setMappingPreset(null)}
          onChanged={loadAllTransportData}
        />
      )}

      {/* -------------------- MODAL: CREATE / EDIT BUS ROUTE -------------------- */}
      {showCreateModal && (
        <Modal title={newRoute.id ? 'Edit Bus Route' : 'Add Bus Route'} onClose={() => setShowCreateModal(false)}>
          <form onSubmit={handleCreateRoute} className="space-y-4">
            <Field label="Bus Route Name" required>
              <input
                type="text"
                required
                placeholder="e.g. Thindal"
                value={newRoute.name}
                onChange={(e) => setNewRoute({ ...newRoute, name: e.target.value })}
                className={inputCls}
              />
            </Field>

            <Field label="Bus Number" required>
              <select
                required
                value={newRoute.vehicleId || ''}
                onChange={(e) => {
                  const selVeh = vehicles.find(v => v.id === e.target.value);
                  setNewRoute({
                    ...newRoute,
                    vehicleId: e.target.value,
                    vehicleNumber: selVeh ? selVeh.registrationNumber : '',
                    capacity: selVeh ? selVeh.seatingCapacity : ''
                  });
                }}
                className={inputCls}
              >
                <option value="">-- Select registered bus --</option>
                {vehicles
                  .filter(v => v.status === 'Active' || v.id === newRoute.vehicleId)
                  .map(v => (
                    <option key={v.id} value={v.id}>
                      {v.registrationNumber}{v.vehicleName && v.vehicleName !== v.registrationNumber ? ` - ${v.vehicleName}` : ''} ({v.seatingCapacity} seats)
                    </option>
                  ))}
              </select>
              <p className="text-xs text-slate-400 mt-1">Only registered vehicles can be selected. Add new buses in the Vehicle tab.</p>
            </Field>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Field label="Driver Name">
                <input
                  type="text"
                  placeholder="e.g. Moorthy"
                  value={newRoute.driverName || ''}
                  onChange={(e) => setNewRoute({ ...newRoute, driverName: e.target.value })}
                  className={inputCls}
                />
              </Field>
              <Field label="Driver Phone">
                <input
                  type="tel"
                  inputMode="numeric"
                  pattern="[0-9]{10}"
                  maxLength={10}
                  placeholder="10-digit number"
                  value={newRoute.driverPhone || ''}
                  onChange={(e) => setNewRoute({ ...newRoute, driverPhone: e.target.value.replace(/\D/g, '').slice(0, 10) })}
                  className={inputCls}
                />
              </Field>
            </div>

            <div className="pt-4 flex justify-end gap-3">
              <button type="button" onClick={() => setShowCreateModal(false)} className={ghostBtn}>Cancel</button>
              <button type="submit" disabled={creating} className={primaryBtn}>
                {creating ? 'Saving...' : (newRoute.id ? 'Update Bus Route' : 'Save')}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* -------------------- MODAL: STUDENT LIST OF A BUS ROUTE -------------------- */}
      {showViewModal && selectedRouteToView && (() => {
        const viewRoute = routes.find(r => r.id === selectedRouteToView.id) || selectedRouteToView;
        const rows = assignmentRows.filter(a => (a.transportRouteId || a.yearRouteId || a.routeId) === viewRoute.id && a.status !== 'REJECTED');
        return (
          <Modal title={`Student List - ${viewRoute.name}`} onClose={() => setShowViewModal(false)} xwide>
            <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
              <div className="flex flex-wrap items-center gap-3 text-sm">
                <span className="text-slate-500 dark:text-slate-400">Vehicle: <b className="text-slate-800 dark:text-slate-100">{viewRoute.vehicleName || 'N/A'}</b></span>
                <span className="px-2.5 py-1 bg-slate-100 dark:bg-slate-700 font-mono text-xs font-bold rounded-md text-slate-700 dark:text-slate-200">
                  {viewRoute.vehicleId ? viewRoute.vehicleNumber : 'No bus assigned'}
                </span>
                <span className="text-slate-500 dark:text-slate-400">Driver: <b className="text-slate-800 dark:text-slate-100">{viewRoute.driverName || 'N/A'}</b></span>
                <span className="text-slate-500 dark:text-slate-400">Students: <b className="text-primary-600">{rows.length} / {viewRoute.capacity}</b></span>
              </div>
              <ExportButtons
                disabled={rows.length === 0}
                onExcel={() => exportRouteStudents(viewRoute, 'excel')}
                onPdf={() => exportRouteStudents(viewRoute, 'pdf')}
              />
            </div>

            <div className="overflow-x-auto border border-slate-100 dark:border-slate-800 rounded-2xl">
              <table className="w-full text-left border-collapse min-w-max">
                <thead>
                  <tr className={theadRowCls}>
                    <th className={thCls}>S.No</th>
                    <th className={thCls}>Admission No</th>
                    <th className={thCls}>Student Name</th>
                    <th className={thCls}>Class</th>
                    <th className={thCls}>Section</th>
                    <th className={thCls}>Stop Name</th>
                    <th className={thCls}>Distance (KM)</th>
                    <th className={thCls}>Travel Mode</th>
                    {canEditThisView && <th className={`${thCls} text-right`}>Action</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm text-slate-600 dark:text-slate-300 font-medium">
                  {rows.length === 0 ? (
                    <tr>
                      <td colSpan={canEditThisView ? 9 : 8} className="p-6 text-center text-sm text-slate-400">
                        No students are assigned to this bus yet. Use the Manage Transport Students tab to add them.
                      </td>
                    </tr>
                  ) : (
                    rows.map((a, i) => {
                      const km = /(\d+(?:\.\d+)?)/.exec(a.busStop?.slabName || '');
                      return (
                        <tr key={a.id} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/40">
                          <td className={tdCls}>{i + 1}</td>
                          <td className={`${tdCls} font-mono text-xs`}>{a.admissionNumber || 'N/A'}</td>
                          <td className={`${tdCls} font-bold text-slate-900 dark:text-white`}>{`${a.firstName || ''} ${a.lastName || ''}`.trim()}</td>
                          <td className={tdCls}>{a.class?.name || '-'}</td>
                          <td className={tdCls}>{a.section?.name || '-'}</td>
                          <td className={tdCls}>{a.busStop?.stopName || a.pickupStop?.stopName || '-'}</td>
                          <td className={tdCls}>{km ? `${Number(km[1])} KM` : '-'}</td>
                          <td className={tdCls}>{a.travelMode || '-'}</td>
                          {canEditThisView && (
                            <td className={`${tdCls} text-right`}>
                              <button
                                type="button"
                                onClick={() => handleUnassignStudent(viewRoute.id, a.id, a.id)}
                                className="text-xs font-bold text-red-600 hover:text-red-700 bg-red-50 hover:bg-red-100 px-2.5 py-1 rounded-lg transition-colors"
                              >
                                Unassign
                              </button>
                            </td>
                          )}
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </Modal>
        );
      })()}

      {/* -------------------- MODAL: CREATE / EDIT VEHICLE -------------------- */}
      {showVehicleModal && (
        <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 rounded-3xl max-w-2xl w-full p-6 sm:p-8 shadow-2xl border border-slate-100 dark:border-slate-800 animate-scale-up max-h-[90vh] overflow-y-auto">
            <div className="flex justify-between items-center mb-6">
              <h3 className="text-xl font-bold text-slate-900 dark:text-white">
                {newVehicle.id ? 'Edit Vehicle Details' : 'Register New Vehicle'}
              </h3>
              <button
                onClick={() => setShowVehicleModal(false)}
                className="p-2 text-slate-400 dark:text-slate-300 hover:text-slate-600 rounded-full hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors"
              >
                <X size={20} />
              </button>
            </div>

            <form onSubmit={handleSaveVehicle} className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-semibold text-slate-700 dark:text-slate-200 mb-1">Vehicle Display Name</label>
                  <input
                    type="text"
                    placeholder="e.g. Yellow Bus 04"
                    value={newVehicle.vehicleName || ''}
                    onChange={(e) => setNewVehicle({ ...newVehicle, vehicleName: e.target.value })}
                    className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-primary-500 bg-white dark:bg-slate-900"
                  />
                </div>

                <div>
                  <label className="block text-sm font-semibold text-slate-700 dark:text-slate-200 mb-1">Vehicle Make / Model</label>
                  <input
                    type="text"
                    placeholder="e.g. Tata Starbus 32-Seater"
                    value={newVehicle.vehicleModel || ''}
                    onChange={(e) => setNewVehicle({ ...newVehicle, vehicleModel: e.target.value })}
                    className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-primary-500 bg-white dark:bg-slate-900"
                  />
                </div>

                <div>
                  <label className="block text-sm font-semibold text-slate-700 dark:text-slate-200 mb-1">Vehicle Code</label>
                  <input
                    type="text"
                    placeholder="e.g. VAN-01"
                    maxLength={50}
                    value={newVehicle.vehicleCode || ''}
                    onChange={(e) => setNewVehicle({ ...newVehicle, vehicleCode: e.target.value })}
                    className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-primary-500 bg-white dark:bg-slate-900"
                  />
                </div>

                <div>
                  <label className="block text-sm font-semibold text-slate-700 dark:text-slate-200 mb-1">Registration Number *</label>
                  <input
                    type="text" required
                    placeholder="e.g. TN 56 K 1146 or MH-12-PQ-4567"
                    value={newVehicle.registrationNumber || ''}
                    onChange={(e) => {
                      const val = e.target.value.toUpperCase();
                      setNewVehicle({ ...newVehicle, registrationNumber: val });
                      setVehicleErrors(prev => ({ ...prev, registrationNumber: null }));
                    }}
                    className={`w-full px-4 py-2.5 rounded-xl border font-mono uppercase ${vehicleErrors.registrationNumber
                      ? 'border-red-500 focus:ring-red-500 bg-red-50/50 dark:bg-red-900/10'
                      : 'border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-primary-500 bg-white dark:bg-slate-900'
                      }`}
                  />
                  {vehicleErrors.registrationNumber && (
                    <p className="text-red-600 text-xs mt-1 font-semibold flex items-center gap-1">
                      <AlertTriangle size={12} /> {vehicleErrors.registrationNumber}
                    </p>
                  )}
                </div>

                <div>
                  <label className="block text-sm font-semibold text-slate-700 dark:text-slate-200 mb-1">Seating Capacity *</label>
                  <input
                    type="number" min="1" required
                    placeholder="e.g. 32"
                    value={newVehicle.seatingCapacity || ''}
                    onChange={(e) => setNewVehicle({ ...newVehicle, seatingCapacity: e.target.value })}
                    className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-primary-500 bg-white dark:bg-slate-900"
                  />
                </div>


                <div>
                  <label className="block text-sm font-semibold text-slate-700 dark:text-slate-200 mb-1">Vehicle Status *</label>
                  <select
                    value={newVehicle.status || 'Active'}
                    onChange={(e) => setNewVehicle({ ...newVehicle, status: e.target.value })}
                    className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-primary-500 bg-white dark:bg-slate-900 appearance-none cursor-pointer"
                  >
                    <option value="Active">Active</option>
                    <option value="Inactive">Inactive</option>
                  </select>
                </div>
              </div>

              <div className="pt-6 border-t border-slate-100 dark:border-slate-800 mt-6">
                <h4 className="font-bold text-slate-900 dark:text-white mb-4 text-sm uppercase tracking-wider">Compliance & Expiry Dates</h4>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  <div>
                    <label className="block text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-1">Fitness Certificate (FC) Expiry *</label>
                    <input
                      type="date" required
                      value={newVehicle.fcExpiryDate || ''}
                      onChange={(e) => setNewVehicle({ ...newVehicle, fcExpiryDate: e.target.value })}
                      className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-primary-500 bg-white dark:bg-slate-900"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-1">Insurance Expiry Date *</label>
                    <input
                      type="date" required
                      value={newVehicle.insuranceExpiryDate || ''}
                      onChange={(e) => setNewVehicle({ ...newVehicle, insuranceExpiryDate: e.target.value })}
                      className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-primary-500 bg-white dark:bg-slate-900"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-1">Pollution Certificate (PUCC) Expiry</label>
                    <input
                      type="date"
                      value={newVehicle.pollutionCertificateExpiryDate || ''}
                      onChange={(e) => setNewVehicle({ ...newVehicle, pollutionCertificateExpiryDate: e.target.value })}
                      className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-primary-500 bg-white dark:bg-slate-900"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-1">Transport Permit Expiry Date</label>
                    <input
                      type="date"
                      value={newVehicle.permitExpiryDate || ''}
                      onChange={(e) => setNewVehicle({ ...newVehicle, permitExpiryDate: e.target.value })}
                      className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-primary-500 bg-white dark:bg-slate-900"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-1">Road Tax Renewal Date</label>
                    <input
                      type="date"
                      value={newVehicle.roadTaxExpiryDate || ''}
                      onChange={(e) => setNewVehicle({ ...newVehicle, roadTaxExpiryDate: e.target.value })}
                      className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-primary-500 bg-white dark:bg-slate-900"
                    />
                  </div>
                </div>
              </div>

              <div className="pt-6 flex justify-end gap-3 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowVehicleModal(false)}
                  className="px-5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingVehicle}
                  className="px-5 py-2.5 rounded-xl bg-primary-600 font-semibold text-white hover:bg-primary-700 disabled:opacity-50 shadow-md shadow-primary-500/20"
                >
                  {savingVehicle ? 'Saving...' : (newVehicle.id ? 'Save Changes' : 'Register Vehicle')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* -------------------- MODAL: VIEW VEHICLE DETAILS -------------------- */}
      {showViewVehicleModal && selectedVehicleToView && (
        <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 rounded-3xl max-w-xl w-full p-6 sm:p-8 shadow-2xl border border-slate-100 dark:border-slate-800 animate-scale-up max-h-[90vh] overflow-y-auto">
            <div className="flex justify-between items-start mb-6">
              <div>
                <h3 className="text-xl font-bold text-slate-900 dark:text-white">{selectedVehicleToView.vehicleName || 'Vehicle Information'}</h3>
                <p className="font-mono text-sm font-bold text-primary-600 dark:text-primary-400 mt-1 uppercase tracking-wide">{selectedVehicleToView.registrationNumber}</p>
              </div>
              <button
                onClick={() => setShowViewVehicleModal(false)}
                className="p-2 text-slate-400 dark:text-slate-300 hover:text-slate-600 rounded-full hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors"
              >
                <X size={20} />
              </button>
            </div>

            <div className="space-y-6">
              {/* Basic Details Box */}
              <div className="grid grid-cols-2 gap-4 bg-slate-50 dark:bg-slate-800 p-4 rounded-2xl">
                <div>
                  <p className="text-xs font-semibold text-slate-400 dark:text-slate-300 uppercase tracking-wider">Make / Model</p>
                  <p className="font-bold text-slate-800 dark:text-slate-100 mt-0.5">{selectedVehicleToView.vehicleModel || 'N/A'}</p>
                </div>
                <div>
                  <p className="text-xs font-semibold text-slate-400 dark:text-slate-300 uppercase tracking-wider">Seating Capacity</p>
                  <p className="font-bold text-slate-800 dark:text-slate-100 mt-0.5">{selectedVehicleToView.seatingCapacity} seats</p>
                </div>
                <div>
                  <p className="text-xs font-semibold text-slate-400 dark:text-slate-300 uppercase tracking-wider">Operational Status</p>
                  <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold mt-1 border ${selectedVehicleToView.status === 'Active' ? 'bg-green-50 text-green-700 border-green-200' : 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                    }`}>
                    {selectedVehicleToView.status}
                  </span>
                </div>
                <div>
                  <p className="text-xs font-semibold text-slate-400 dark:text-slate-300 uppercase tracking-wider">Assigned Routes</p>
                  <div className="flex flex-wrap gap-1 mt-1">
                    {selectedVehicleToView.assignedRouteIds && selectedVehicleToView.assignedRouteIds.length > 0 ? (
                      selectedVehicleToView.assignedRouteIds.map(rid => (
                        <span key={rid} className="px-2 py-0.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded text-xs font-bold">
                          {getRouteName(rid)}
                        </span>
                      ))
                    ) : (
                      <span className="text-xs text-slate-400 dark:text-slate-300 italic font-medium">None</span>
                    )}
                  </div>
                </div>
              </div>

              {/* Compliance Status Block */}
              <div>
                <h4 className="font-bold text-slate-900 dark:text-white mb-4 text-sm uppercase tracking-wider">Compliance Status</h4>
                <div className="space-y-3">
                  {[
                    { label: 'Fitness Certificate (FC)', date: selectedVehicleToView.fcExpiryDate },
                    { label: 'Insurance Policy', date: selectedVehicleToView.insuranceExpiryDate },
                    { label: 'Pollution Certificate (PUCC)', date: selectedVehicleToView.pollutionCertificateExpiryDate },
                    { label: 'Transport Permit', date: selectedVehicleToView.permitExpiryDate },
                    { label: 'Road Tax', date: selectedVehicleToView.roadTaxExpiryDate }
                  ].map(doc => {
                    const status = getExpiryStatus(doc.date);
                    return (
                      <div key={doc.label} className="flex items-center justify-between p-3 rounded-xl border border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs">
                        <div className="flex items-center gap-3">
                          <Calendar size={18} className="text-slate-400 dark:text-slate-300" />
                          <div>
                            <p className="text-sm font-bold text-slate-800 dark:text-slate-200">{doc.label}</p>
                            <p className="text-xs text-slate-400 dark:text-slate-300 font-mono">{doc.date || 'Not specified'}</p>
                          </div>
                        </div>
                        <div>
                          {status === 'expired' ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-black bg-red-100 text-red-700 border border-red-200">
                              <ShieldAlert size={12} /> Expired
                            </span>
                          ) : status === 'expiring' ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-black bg-amber-100 text-amber-700 border border-amber-200">
                              <AlertTriangle size={12} /> Expiring Soon
                            </span>
                          ) : doc.date ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-black bg-green-100 text-green-700 border border-green-200">
                              <CheckCircle2 size={12} /> Valid
                            </span>
                          ) : (
                            <span className="text-xs text-slate-400 dark:text-slate-300 italic">No Record</span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Delete Route Confirmation */}
      <ConfirmModal
        isOpen={confirmDeleteState.isOpen}
        title="Delete Transport Route"
        message={`Are you sure you want to delete "${confirmDeleteState.name}"? This action cannot be undone.`}
        confirmText="Delete Route"
        onConfirm={handleDeleteRoute}
        onCancel={() => setConfirmDeleteState({ isOpen: false, id: null, name: '' })}
      />

      {/* Delete Vehicle Confirmation */}
      <ConfirmModal
        isOpen={vehicleConfirmDeleteState.isOpen}
        title="Delete Registered Vehicle"
        message={`Are you sure you want to delete vehicle "${vehicleConfirmDeleteState.name}"?`}
        confirmText="Delete Vehicle"
        onConfirm={handleDeleteVehicle}
        onCancel={() => setVehicleConfirmDeleteState({ isOpen: false, id: null, name: '' })}
      />

      {/* Approve Blockers Modal */}
      {blockersModalOpen && (
        <Modal title={`Resolve items before approving ${selectedYear?.label || ''}`} onClose={() => setBlockersModalOpen(false)}>
          <div className="space-y-3">
            <p className="text-sm text-slate-600 dark:text-slate-300">
              Complete each item below, then click <b>Approve setup</b> again.
            </p>
            <div className="space-y-2 max-h-80 overflow-y-auto">
              {(yearOverview?.blockers || []).map((b, idx) => (
                <div
                  key={`${b.code || 'blocker'}-${b.rowId || idx}`}
                  className="p-3 rounded-xl border border-amber-200 bg-amber-50/70 dark:bg-amber-950/20 flex items-center justify-between gap-3"
                >
                  <div className="text-sm text-amber-900 dark:text-amber-200">
                    <span className="font-semibold block">{b.message}</span>
                    {b.tab && (
                      <span className="text-xs text-amber-700 dark:text-amber-300">
                        Tab: {b.tab === 'routes' ? 'Bus Route' : b.tab === 'stops' ? 'Bus Stop' : b.tab === 'fees' ? 'Bus Fee Entry' : 'Manage Transport Students'}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => handleJumpToBlocker(b)}
                    className="px-3 py-1.5 rounded-lg bg-white dark:bg-slate-800 border border-amber-300 text-xs font-bold text-amber-800 dark:text-amber-200 hover:bg-amber-100 shrink-0"
                  >
                    Go to item
                  </button>
                </div>
              ))}
            </div>
            <div className="pt-2 flex justify-end">
              <button type="button" onClick={() => setBlockersModalOpen(false)} className={ghostBtn}>
                Close
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* Reopen Setup Modal */}
      {reopenModalOpen && (
        <Modal title={`Reopen ${selectedYear?.label || ''} Transport Setup`} onClose={() => setReopenModalOpen(false)}>
          <form onSubmit={handleReopenSubmit} className="space-y-4">
            <Field label="Reason for reopening" required>
              <textarea
                required
                rows={3}
                placeholder="Describe what needs to be updated..."
                value={reopenReason}
                onChange={(e) => setReopenReason(e.target.value)}
                className={inputCls}
              />
            </Field>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setReopenModalOpen(false)} className={ghostBtn}>Cancel</button>
              <button type="submit" disabled={actionBusy} className={primaryBtn}>
                {actionBusy ? 'Reopening...' : 'Reopen setup'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* Cancel Setup Modal */}
      {cancelModalOpen && (
        <Modal title={`Cancel ${selectedYear?.label || ''} Transport Setup`} onClose={() => setCancelModalOpen(false)}>
          <form onSubmit={handleCancelSubmit} className="space-y-4">
            <p className="text-sm text-slate-600 dark:text-slate-300">
              Cancelling discards draft setup data for {selectedYear?.label}. Current-year transport routes, vehicles, and billing are not affected.
            </p>
            <Field label="Reason (optional)">
              <input
                type="text"
                placeholder="Optional note..."
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                className={inputCls}
              />
            </Field>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setCancelModalOpen(false)} className={ghostBtn}>Keep setup</button>
              <button
                type="submit"
                disabled={actionBusy}
                className="px-4 py-2 rounded-xl bg-red-600 text-white text-sm font-bold hover:bg-red-700 disabled:opacity-50"
              >
                {actionBusy ? 'Cancelling...' : 'Confirm cancel setup'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}

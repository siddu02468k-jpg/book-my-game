import React, { useState, useEffect } from 'react';
import { 
  Plus, 
  Building2, 
  Calendar, 
  IndianRupee, 
  Check, 
  Power, 
  AlertCircle, 
  Sparkles, 
  QrCode, 
  Search, 
  CheckCircle2,
  ShieldAlert,
  Wallet,
  ExternalLink,
  ArrowUpRight,
  Edit2,
  X,
  Download,
  Upload,
  Database,
  ShieldCheck,
  Clock,
  Camera,
  Image,
  Trash2,
  MapPin,
  BadgeCheck,
  FileText,
  UploadCloud,
  Ban,
  MessageSquare,
  CalendarDays,
  Wrench,
  Layers
} from 'lucide-react';
import { Venue, VenueResource, Booking, User } from '../types';
import { api } from '../services/api';
import { triggerHaptic } from '../utils/device';

const getIstDateStr = (): string => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().split('T')[0];

interface OwnerPortalProps {
  user: User | null;
  venues: Venue[];
  bookings: Booking[];
  onRefreshData: () => void;
  onOpenAuth: () => void;
  onUserUpdate?: (user: User) => void;
}

export const OwnerPortal: React.FC<OwnerPortalProps> = ({
  user,
  venues,
  bookings,
  onRefreshData,
  onOpenAuth,
  onUserUpdate,
}) => {
  const [showAddModal, setShowAddModal] = useState(false);
  const [editingVenue, setEditingVenue] = useState<Venue | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ownerBannerMsg, setOwnerBannerMsg] = useState<string | null>(null);

  // QR Pass check-in state
  const [scanRef, setScanRef] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [verifyMessage, setVerifyMessage] = useState<string | null>(null);

  // New venue form fields
  const [name, setName] = useState('');
  const [area, setArea] = useState('Budhawarpet');
  const [address, setAddress] = useState('');
  const [googleMapsUrl, setGoogleMapsUrl] = useState('');
  const [pitchType, setPitchType] = useState('FIFA Standard AstroTurf');
  const [pricePerHour, setPricePerHour] = useState(600);
  const [weekendPrice, setWeekendPrice] = useState(750);
  const [withLightsPrice, setWithLightsPrice] = useState<string>('800');
  const [weekendWithLightsPrice, setWeekendWithLightsPrice] = useState<string>('950');
  const [openHour, setOpenHour] = useState(6);
  const [closeHour, setCloseHour] = useState(23);
  const [sports, setSports] = useState<string[]>(['cricket']);
  const [amenitiesList, setAmenitiesList] = useState<string[]>([
    'Floodlights', 'Parking', 'Drinking Water', 'Changing Rooms', 'Washrooms'
  ]);
  const [description, setDescription] = useState('');

  // Turf Photos state (User rule: "ask them to upload the photos of turf")
  const [images, setImages] = useState<string[]>([]);
  const [urlInput, setUrlInput] = useState('');

  // Real Owner Verification state (User rule: "make sure they are the real owners of the turf")
  const [ownerFullName, setOwnerFullName] = useState(user?.name || '');
  const [ownerPhone, setOwnerPhone] = useState(user?.phone || '');
  const [ownerAltPhone, setOwnerAltPhone] = useState('');
  const [governmentIdType, setGovernmentIdType] = useState('Electricity Bill of Turf Facility');
  const [governmentIdNumber, setGovernmentIdNumber] = useState('');
  const [ownershipDocProof, setOwnershipDocProof] = useState<string>('');
  const [ownerDeclaration, setOwnerDeclaration] = useState(false);

  // Receiving UPI & Bank state (User rule: "ask other importent details like upi id and etc.")
  const [ownerUpiId, setOwnerUpiId] = useState('');
  const [bankAccountNumber, setBankAccountNumber] = useState('');
  const [bankIfsc, setBankIfsc] = useState('');

  const handlePhotoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    Array.from(files).forEach((file) => {
      const reader = new FileReader();
      reader.onload = (event) => {
        if (event.target?.result) {
          setImages((prev) => [...prev, event.target!.result as string]);
        }
      };
      reader.readAsDataURL(file);
    });
    e.target.value = '';
  };

  const handleDocUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      if (event.target?.result) {
        setOwnershipDocProof(event.target.result as string);
      }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleAddImageUrl = () => {
    if (!urlInput.trim()) return;
    setImages((prev) => [...prev, urlInput.trim()]);
    setUrlInput('');
  };

  const handleRemoveImage = (index: number) => {
    setImages((prev) => prev.filter((_, i) => i !== index));
  };

  const toggleSport = (sportSlug: string) => {
    setSports((prev) =>
      prev.includes(sportSlug)
        ? prev.length > 1
          ? prev.filter((s) => s !== sportSlug)
          : prev
        : [...prev, sportSlug]
    );
  };

  const toggleAmenity = (amenity: string) => {
    setAmenitiesList((prev) =>
      prev.includes(amenity)
        ? prev.filter((a) => a !== amenity)
        : [...prev, amenity]
    );
  };

  const isOwner = user?.role === 'owner';

  // Method 1: Platform Commission Settlement & Turf UPI Management
  const [settleVenue, setSettleVenue] = useState<Venue | null>(null);
  const [settleAmount, setSettleAmount] = useState<number>(0);
  const [settleRef, setSettleRef] = useState<string>('');
  const [settling, setSettling] = useState<boolean>(false);
  const [settleSuccessMsg, setSettleSuccessMsg] = useState<string | null>(null);

  const [editingUpiVenueId, setEditingUpiVenueId] = useState<string | null>(null);
  const [editUpiValue, setEditUpiValue] = useState<string>('');
  const [savingUpi, setSavingUpi] = useState<boolean>(false);

  const handleStartEditUpi = (v: Venue) => {
    setEditingUpiVenueId(v.id);
    setEditUpiValue(v.ownerUpiId || '');
  };

  const handleSaveUpi = async (venueId: string) => {
    if (!editUpiValue.trim() || !editUpiValue.includes('@')) {
      alert('Please enter a valid UPI address (e.g. name@bank)');
      return;
    }
    try {
      setSavingUpi(true);
      await api.updateVenueUpi(venueId, editUpiValue.trim());
      triggerHaptic();
      setEditingUpiVenueId(null);
      onRefreshData();
    } catch (err: any) {
      alert(err.message || 'Failed to update UPI');
    } finally {
      setSavingUpi(false);
    }
  };

  const handleOpenSettle = (v: Venue) => {
    setSettleVenue(v);
    const amount = (v.unpaidCommission && v.unpaidCommission > 0) ? v.unpaidCommission : 100;
    setSettleAmount(amount);
    setSettleRef('');
    setSettleSuccessMsg(null);
  };

  const handleConfirmSettle = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settleVenue) return;
    if (!settleRef.trim() || settleRef.trim().length < 4) {
      alert('Please enter your UPI UTR / Transaction Reference ID (at least 4 characters).');
      return;
    }
    try {
      setSettling(true);
      const res = await api.settleCommission(settleVenue.id, settleAmount, settleRef.trim());
      triggerHaptic();
      setSettleSuccessMsg(res.message);
      onRefreshData();
      loadCommissionReport();
      setTimeout(() => {
        setSettleVenue(null);
        setSettleSuccessMsg(null);
      }, 2500);
    } catch (err: any) {
      alert(err.message || 'Settlement failed');
    } finally {
      setSettling(false);
    }
  };

  // Owner Commission Ledger & Weekend Settlement Report
  const [commissionReport, setCommissionReport] = useState<any>(null);
  const [loadingCommission, setLoadingCommission] = useState<boolean>(false);

  const loadCommissionReport = async () => {
    if (!user || user.role !== 'owner') return;
    try {
      setLoadingCommission(true);
      const report = await api.getOwnerCommissionReport();
      setCommissionReport(report);
    } catch {
      // Ignored if not authorized
    } finally {
      setLoadingCommission(false);
    }
  };

  useEffect(() => {
    if (isOwner) {
      loadCommissionReport();
    }
  }, [isOwner, venues.length, bookings.length]);

  // Offline / Walk-in Slot Blocker State
  const [blockVenueId, setBlockVenueId] = useState<string>('');
  const [blockResourceId, setBlockResourceId] = useState<string>('');
  const [blockDate, setBlockDate] = useState<string>(() => getIstDateStr());
  const [slotMatrix, setSlotMatrix] = useState<any[]>([]);
  const [loadingSlotMatrix, setLoadingSlotMatrix] = useState<boolean>(false);
  const [blockedBookings, setBlockedBookings] = useState<Booking[]>([]);
  const [slotActionMessage, setSlotActionMessage] = useState<string | null>(null);
  const [blockingHour, setBlockingHour] = useState<number | null>(null);
  const [blockReason, setBlockReason] = useState<string>('Walk-in Cash Booking');

  // Multi-Resource Management & Per-Resource Bookings Filter State
  const [expandedResourcesVenueId, setExpandedResourcesVenueId] = useState<string | null>(null);
  const [newResourceName, setNewResourceName] = useState<string>('');
  const [newResourcePrice, setNewResourcePrice] = useState<number>(600);
  const [newResourceWeekendPrice, setNewResourceWeekendPrice] = useState<string>('');
  const [newResourceWithLightsPrice, setNewResourceWithLightsPrice] = useState<string>('');
  const [newResourceWeekendWithLightsPrice, setNewResourceWeekendWithLightsPrice] = useState<string>('');
  const [newResourceSport, setNewResourceSport] = useState<string>('');
  const [editingResourceId, setEditingResourceId] = useState<string | null>(null);
  const [editResName, setEditResName] = useState<string>('');
  const [editResSport, setEditResSport] = useState<string>('');
  const [editResPrice, setEditResPrice] = useState<number>(600);
  const [editResWkPrice, setEditResWkPrice] = useState<string>('');
  const [editResLightsPrice, setEditResLightsPrice] = useState<string>('');
  const [editResWkLightsPrice, setEditResWkLightsPrice] = useState<string>('');
  const [maintReasonInput, setMaintReasonInput] = useState<string>('Net / Court Maintenance');
  const [maintWindowResourceId, setMaintWindowResourceId] = useState<string | null>(null);
  const [maintWinDate, setMaintWinDate] = useState<string>(() => getIstDateStr());
  const [maintWinStart, setMaintWinStart] = useState<number>(10);
  const [maintWinEnd, setMaintWinEnd] = useState<number>(12);
  const [savingResource, setSavingResource] = useState<boolean>(false);

  const [bookingVenueFilter, setBookingVenueFilter] = useState<string>('all');
  const [bookingResourceFilter, setBookingResourceFilter] = useState<string>('all');

  useEffect(() => {
    if (venues.length > 0 && !blockVenueId) {
      setBlockVenueId(venues[0].id);
    }
  }, [venues, blockVenueId]);

  useEffect(() => {
    const selectedVenue = venues.find((v) => v.id === blockVenueId);
    const venueResources = selectedVenue?.resources || [];
    if (venueResources.length === 0) {
      setBlockResourceId('');
      return;
    }
    if (!venueResources.some((r) => r.id === blockResourceId)) {
      const def = venueResources.find((r) => r.isActive && r.status === 'active') || venueResources[0];
      setBlockResourceId(def?.id || '');
    }
  }, [venues, blockVenueId, blockResourceId]);

  const loadSlotsForBlocking = async (venueId: string, date: string, resourceId?: string) => {
    if (!venueId) return;
    try {
      setLoadingSlotMatrix(true);
      const [slotsData, blockedData] = await Promise.all([
        api.getVenueSlots(venueId, date, resourceId || undefined),
        api.getBlockedSlots(venueId, date, resourceId || undefined)
      ]);
      setSlotMatrix(slotsData);
      setBlockedBookings(blockedData || []);
    } catch (err: any) {
      console.error('Failed to load slots for blocking:', err);
    } finally {
      setLoadingSlotMatrix(false);
    }
  };

  useEffect(() => {
    if (blockVenueId) {
      loadSlotsForBlocking(blockVenueId, blockDate, blockResourceId || undefined);
    }
  }, [blockVenueId, blockDate, blockResourceId]);

  const handleExecuteBlock = async () => {
    if (!blockVenueId || blockingHour === null) return;
    try {
      triggerHaptic();
      const res = await api.blockSlot(blockVenueId, blockDate, blockingHour, 1, blockReason, blockResourceId || undefined);
      setSlotActionMessage(res.message || 'Slot successfully blocked for offline play!');
      setBlockingHour(null);
      await loadSlotsForBlocking(blockVenueId, blockDate, blockResourceId || undefined);
      onRefreshData();
      setTimeout(() => setSlotActionMessage(null), 4000);
    } catch (err: any) {
      alert(err.message || 'Failed to block slot');
    }
  };

  const handleExecuteUnblock = async (bookingId: string) => {
    if (!blockVenueId || !bookingId) return;
    try {
      triggerHaptic();
      const res = await api.unblockSlot(blockVenueId, bookingId);
      setSlotActionMessage(res.message || 'Slot unblocked successfully!');
      await loadSlotsForBlocking(blockVenueId, blockDate, blockResourceId || undefined);
      onRefreshData();
      setTimeout(() => setSlotActionMessage(null), 4000);
    } catch (err: any) {
      alert(err.message || 'Failed to unblock slot');
    }
  };

  const handleAddResource = async (venue: Venue) => {
    if (!newResourceName.trim()) {
      setError('Please enter a resource name (e.g. Net 2, Court 1, Turf A).');
      return;
    }
    try {
      setSavingResource(true);
      setError(null);
      const res = await api.createOwnerResource(venue.id, {
        name: newResourceName.trim(),
        sportSlug: newResourceSport || venue.sports?.[0] || 'cricket',
        pricePerHour: Number(newResourcePrice) || venue.pricePerHour,
        weekendPricePerHour: newResourceWeekendPrice.trim() ? Number(newResourceWeekendPrice) : undefined,
        withLightsPricePerHour: newResourceWithLightsPrice.trim() ? Number(newResourceWithLightsPrice) : undefined,
        weekendWithLightsPricePerHour: newResourceWeekendWithLightsPrice.trim()
          ? Number(newResourceWeekendWithLightsPrice)
          : undefined,
      });
      triggerHaptic();
      setNewResourceName('');
      setNewResourceWeekendPrice('');
      setNewResourceWithLightsPrice('');
      setNewResourceWeekendWithLightsPrice('');
      setOwnerBannerMsg(res.message);
      onRefreshData();
      setTimeout(() => setOwnerBannerMsg(null), 4000);
    } catch (err: any) {
      setError(err.message || 'Failed to create resource');
    } finally {
      setSavingResource(false);
    }
  };

  const handleSaveResourceEdit = async (venueId: string, resourceId: string) => {
    if (!editResName.trim()) return;
    try {
      setSavingResource(true);
      setError(null);
      const res = await api.updateOwnerResource(venueId, resourceId, {
        name: editResName.trim(),
        sportSlug: editResSport || undefined,
        pricePerHour: Number(editResPrice),
        weekendPricePerHour: editResWkPrice.trim() ? Number(editResWkPrice) : undefined,
        withLightsPricePerHour: editResLightsPrice.trim() ? Number(editResLightsPrice) : undefined,
        weekendWithLightsPricePerHour: editResWkLightsPrice.trim() ? Number(editResWkLightsPrice) : undefined,
      });
      triggerHaptic();
      setEditingResourceId(null);
      setOwnerBannerMsg(res.message);
      onRefreshData();
      setTimeout(() => setOwnerBannerMsg(null), 4000);
    } catch (err: any) {
      setError(err.message || 'Failed to update resource');
    } finally {
      setSavingResource(false);
    }
  };

  const handleToggleResourceStatus = async (venueId: string, resourceId: string) => {
    try {
      setError(null);
      const res = await api.toggleOwnerResource(venueId, resourceId);
      triggerHaptic();
      setOwnerBannerMsg(res.message);
      onRefreshData();
      setTimeout(() => setOwnerBannerMsg(null), 4000);
    } catch (err: any) {
      setError(err.message || 'Failed to toggle resource');
    }
  };

  const handleToggleResourceMaintenance = async (venueId: string, resource: VenueResource) => {
    const enabling = resource.status !== 'maintenance';
    try {
      setError(null);
      const res = await api.setResourceMaintenance(venueId, resource.id, {
        enabled: enabling,
        reason: enabling ? maintReasonInput.trim() || 'Scheduled Maintenance' : undefined,
      });
      triggerHaptic();
      setOwnerBannerMsg(res.message);
      onRefreshData();
      setTimeout(() => setOwnerBannerMsg(null), 4000);
    } catch (err: any) {
      setError(err.message || 'Failed to update maintenance state');
    }
  };

  const handleAddMaintenanceWindow = async (venueId: string, resourceId: string) => {
    try {
      setError(null);
      setSavingResource(true);
      const res = await api.setResourceMaintenance(venueId, resourceId, {
        date: maintWinDate,
        startHour: Number(maintWinStart),
        endHour: Number(maintWinEnd),
        reason: maintReasonInput.trim() || 'Scheduled Maintenance Window',
      });
      triggerHaptic();
      setMaintWindowResourceId(null);
      setOwnerBannerMsg(res.message);
      onRefreshData();
      setTimeout(() => setOwnerBannerMsg(null), 4000);
    } catch (err: any) {
      setError(err.message || 'Failed to add maintenance window');
    } finally {
      setSavingResource(false);
    }
  };

  const handleDeleteResource = async (venueId: string, resource: VenueResource) => {
    if (!window.confirm(`Delete resource "${resource.name}"?`)) return;
    try {
      setError(null);
      const res = await api.deleteOwnerResource(venueId, resource.id);
      triggerHaptic();
      setOwnerBannerMsg(res.message);
      onRefreshData();
      setTimeout(() => setOwnerBannerMsg(null), 4000);
    } catch (err: any) {
      setError(err.message || 'Failed to delete resource');
    }
  };

  const handleOpenEditVenue = (v: Venue) => {
    setEditingVenue(v);
    setName(v.name);
    setArea(v.area);
    setAddress(v.address || '');
    setGoogleMapsUrl(v.googleMapsUrl || '');
    setPitchType(v.pitchType || 'FIFA Standard AstroTurf');
    setPricePerHour(v.pricePerHour);
    setWeekendPrice(v.weekendPricePerHour || v.pricePerHour + 100);
    setWithLightsPrice(v.withLightsPricePerHour ? String(v.withLightsPricePerHour) : '');
    setWeekendWithLightsPrice(v.weekendWithLightsPricePerHour ? String(v.weekendWithLightsPricePerHour) : '');
    setOpenHour(v.openHour);
    setCloseHour(v.closeHour);
    setSports(v.sports || ['cricket']);
    setAmenitiesList(v.amenities || []);
    setDescription(v.description || '');
    setImages(v.images || []);
    setOwnerFullName(v.ownerFullName || user?.name || '');
    setOwnerPhone(v.ownerPhone || user?.phone || '');
    setOwnerAltPhone(v.ownerAltPhone || '');
    setGovernmentIdType(v.governmentIdType || 'Electricity Bill of Turf Facility');
    setGovernmentIdNumber(v.governmentIdNumber || '');
    setOwnershipDocProof(v.ownershipDocProof || '');
    setOwnerUpiId(v.ownerUpiId || '');
    setOwnerDeclaration(true);
    setError(null);
    setShowAddModal(true);
  };

  const handleOpenCreateVenue = () => {
    setEditingVenue(null);
    setName('');
    setArea('Budhawarpet');
    setAddress('');
    setGoogleMapsUrl('');
    setPitchType('FIFA Standard AstroTurf');
    setPricePerHour(600);
    setWeekendPrice(750);
    setWithLightsPrice('800');
    setWeekendWithLightsPrice('950');
    setOpenHour(6);
    setCloseHour(23);
    setSports(['cricket']);
    setAmenitiesList(['Floodlights', 'Parking', 'Drinking Water', 'Changing Rooms', 'Washrooms']);
    setDescription('');
    setImages([]);
    setOwnerFullName(user?.name || '');
    setOwnerPhone(user?.phone || '');
    setOwnerAltPhone('');
    setGovernmentIdNumber('');
    setOwnershipDocProof('');
    setOwnerUpiId('');
    setOwnerDeclaration(false);
    setError(null);
    setShowAddModal(true);
  };

  const handleDeleteVenue = async (venue: Venue) => {
    if (!window.confirm(`Delete "${venue.name}" permanently? Active upcoming bookings must be resolved first.`)) return;
    try {
      setError(null);
      triggerHaptic('heavy');
      const res = await api.deleteOwnerVenue(venue.id);
      setOwnerBannerMsg(res.message);
      onRefreshData();
      setTimeout(() => setOwnerBannerMsg(null), 5000);
    } catch (err: any) {
      setError(err.message || 'Failed to delete venue.');
    }
  };

  const handleConfirmUpiPaid = async (bookingId: string) => {
    try {
      setError(null);
      triggerHaptic('medium');
      const res = await api.confirmOwnerUpiPayment(bookingId);
      setOwnerBannerMsg(res.message);
      onRefreshData();
      loadCommissionReport();
      setTimeout(() => setOwnerBannerMsg(null), 5000);
    } catch (err: any) {
      setError(err.message || 'Failed to verify payment.');
    }
  };

  const handleVerifyPass = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!scanRef.trim()) return;

    try {
      setVerifying(true);
      setVerifyMessage(null);
      setError(null);
      const res = await api.verifyPass(scanRef.trim());
      triggerHaptic();
      setVerifyMessage(res.message);
      setScanRef('');
      onRefreshData();
      setTimeout(() => setVerifyMessage(null), 5000);
    } catch (err: any) {
      setError(err.message || 'Verification failed');
    } finally {
      setVerifying(false);
    }
  };

  const handleBecomeOwner = async () => {
    if (!user) {
      onOpenAuth();
      return;
    }
    try {
      triggerHaptic();
      const updatedUser = await api.becomeOwner();
      if (updatedUser && onUserUpdate) {
        onUserUpdate(updatedUser);
      }
      onRefreshData();
    } catch (err: any) {
      setError(err.message || 'Failed to become owner');
    }
  };

  const handleToggleActive = async (venueId: string) => {
    try {
      setError(null);
      triggerHaptic();
      await api.toggleVenueActive(venueId);
      onRefreshData();
    } catch (err: any) {
      console.error('Failed to toggle venue active status', err);
      setError(err.message || 'Failed to update venue status. If locked due to commission, please settle commission first.');
    }
  };

  const handleUpdateStatus = async (bookingId: string, status: 'completed' | 'cancelled', payment?: 'paid') => {
    try {
      triggerHaptic();
      await api.updateBookingStatus(bookingId, status, payment);
      onRefreshData();
    } catch (err: any) {
      console.error(err);
    }
  };

  const handleAddVenue = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      setIsSubmitting(true);
      setError(null);

      // Validate Turf Photos rule
      if (images.length === 0) {
        throw new Error('Please upload at least 1 clear photo of your turf or sports facility.');
      }

      // Validate Real Owner Verification rules
      if (!ownerFullName.trim()) {
        throw new Error('Owner real legal name is required for verification.');
      }
      if (!ownerPhone.trim()) {
        throw new Error('Owner mobile number is required.');
      }
      if (!governmentIdNumber.trim()) {
        throw new Error(`Please provide the ${governmentIdType} document number to prove genuine ownership.`);
      }
      if (!ownerDeclaration) {
        throw new Error('Please agree to the Owner Declaration confirming genuine legal ownership.');
      }

      // Validate Receiving UPI ID
      const upi = ownerUpiId.trim();
      if (!upi || !upi.includes('@')) {
        throw new Error('Please enter a valid receiving UPI ID (e.g. yourname@okhdfcbank or 9876543210@ybl).');
      }

      if (editingVenue) {
        const res = await api.updateOwnerVenue(editingVenue.id, {
          name: name.trim(),
          area: area.trim(),
          address: address.trim(),
          googleMapsUrl: googleMapsUrl.trim(),
          pitchType: pitchType.trim(),
          pricePerHour,
          weekendPricePerHour: weekendPrice,
          withLightsPricePerHour: withLightsPrice.trim() ? Number(withLightsPrice) : undefined,
          weekendWithLightsPricePerHour: weekendWithLightsPrice.trim() ? Number(weekendWithLightsPrice) : undefined,
          openHour,
          closeHour,
          sports,
          amenities: amenitiesList,
          description: description.trim(),
          images,
          ownerUpiId: upi,
        });
        setOwnerBannerMsg(res.message);
      } else {
        const res = await api.addOwnerVenue({
          name: name.trim(),
          area: area.trim(),
          address: address.trim(),
          googleMapsUrl: googleMapsUrl.trim(),
          pitchType: pitchType.trim(),
          pricePerHour,
          weekendPricePerHour: weekendPrice,
          withLightsPricePerHour: withLightsPrice.trim() ? Number(withLightsPrice) : undefined,
          weekendWithLightsPricePerHour: weekendWithLightsPrice.trim() ? Number(weekendWithLightsPrice) : undefined,
          openHour,
          closeHour,
          sports,
          amenities: amenitiesList,
          description: description.trim(),
          images,
          ownerFullName: ownerFullName.trim(),
          ownerPhone: ownerPhone.trim(),
          ownerAltPhone: ownerAltPhone.trim(),
          governmentIdType,
          governmentIdNumber: governmentIdNumber.trim(),
          ownershipDocProof,
          ownerUpiId: upi,
          bankAccountNumber: bankAccountNumber.trim(),
          bankIfsc: bankIfsc.trim()
        });
        setOwnerBannerMsg(res.message);
      }

      triggerHaptic();
      setShowAddModal(false);
      setEditingVenue(null);
      setName('');
      setAddress('');
      setGoogleMapsUrl('');
      setImages([]);
      setGovernmentIdNumber('');
      setOwnershipDocProof('');
      setOwnerDeclaration(false);
      onRefreshData();
      setTimeout(() => setOwnerBannerMsg(null), 6000);
    } catch (err: any) {
      setError(err.message || 'Error listing venue');
    } finally {
      setIsSubmitting(false);
    }
  };

  const totalRevenue = bookings
    .filter(b => b.status !== 'cancelled')
    .reduce((sum, b) => sum + b.amount, 0);

  const totalTurfEarnings = bookings
    .filter(b => b.status !== 'cancelled')
    .reduce((sum, b) => sum + (b.turfEarnings || b.baseAmount || Math.round(b.amount / 1.05)), 0);

  const totalCommissionAccrued = venues.reduce((acc, v) => acc + (v.unpaidCommission || 0), 0);

  return (
    <div className="space-y-6 pb-20">
      
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <span className="text-[10px] font-bold tracking-wider uppercase px-2.5 py-0.5 rounded-full bg-sport-500/10 text-sport-400 border border-sport-500/20">
            Manager Console
          </span>
          <h1 className="text-xl font-black text-white uppercase tracking-tight mt-1">
            Turf Owner Dashboard &amp; Verification Portal
          </h1>
          <p className="text-xs text-slate-400">Manage courts, monitor booking schedules & track revenue</p>
        </div>

        {isOwner && (
          <button
            onClick={() => {
              triggerHaptic();
              handleOpenCreateVenue();
            }}
            className="flex items-center space-x-1.5 px-4 py-2 rounded-xl bg-sport-500 hover:bg-sport-400 text-black font-extrabold text-xs shadow-glow transition self-start active:scale-95"
          >
            <Plus className="w-4 h-4" />
            <span>List New Venue</span>
          </button>
        )}
      </div>

      {ownerBannerMsg && (
        <div className="p-3.5 rounded-2xl bg-sport-500/15 border border-sport-500/40 text-sport-300 text-xs flex items-center space-x-2">
          <CheckCircle2 className="w-4 h-4 text-sport-400 flex-shrink-0" />
          <span className="font-semibold">{ownerBannerMsg}</span>
        </div>
      )}

      {/* Onboarding State if not owner */}
      {!isOwner && (
        <div className="bg-[#111815] border border-sport-500/40 rounded-3xl p-6 sm:p-8 text-center max-w-xl mx-auto space-y-4 shadow-xl">
          <div className="w-14 h-14 rounded-2xl bg-sport-500/10 border border-sport-500/30 text-sport-400 flex items-center justify-center mx-auto shadow-glow-sm">
            <Building2 className="w-7 h-7" />
          </div>
          <div>
            <h3 className="text-lg font-black text-white uppercase">List your venue in Kurnool</h3>
            <p className="text-xs text-slate-300 mt-1 leading-relaxed">
              Accept live online bookings for your badminton court, cricket turf, pickleball turf, or sports complex and keep 100% of your court fee.
            </p>
          </div>

          <div className="pt-2">
            <button
              onClick={handleBecomeOwner}
              className="px-6 py-3 rounded-xl bg-sport-500 hover:bg-sport-400 text-black font-extrabold text-xs shadow-glow transition active:scale-95"
            >
              {user ? 'Activate Venue Owner Role (Instant)' : 'Sign In to List Venue'}
            </button>
          </div>
        </div>
      )}

      {/* Management Content */}
      {isOwner && (
        <div className="space-y-6">
          
          {/* QR Pass Check-in Box */}
          <div className="bg-[#111815] border border-sport-500/40 rounded-2xl p-5 shadow-glow-sm">
            <div className="flex items-center space-x-2 mb-2">
              <QrCode className="w-5 h-5 text-sport-400" />
              <h3 className="text-sm font-black text-white uppercase tracking-tight">
                Quick Player Check-in / Scan Pass
              </h3>
            </div>
            <p className="text-xs text-slate-400 mb-3">
              Scan or enter the player's 6-digit booking reference code (e.g. <code>BMG-492018</code>) to mark them as checked in and paid.
            </p>

            {verifyMessage && (
              <div className="mb-3 p-3 rounded-xl bg-sport-500/10 border border-sport-500/40 text-sport-400 text-xs flex items-center space-x-2">
                <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
                <span>{verifyMessage}</span>
              </div>
            )}

            {error && (
              <div className="mb-3 p-3 rounded-xl bg-rose-950/50 border border-rose-800 text-rose-300 text-xs flex items-center space-x-2">
                <AlertCircle className="w-4 h-4 flex-shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <form onSubmit={handleVerifyPass} className="flex gap-2">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-500 absolute left-3 top-3" />
                <input
                  type="text"
                  value={scanRef}
                  onChange={(e) => setScanRef(e.target.value.toUpperCase())}
                  placeholder="Enter Ref Code (e.g. BMG-492018)..."
                  className="w-full pl-9 pr-3 py-2.5 rounded-xl bg-[#0a0f0d] border border-[#1e2923] text-xs text-white font-mono uppercase focus:outline-none focus:border-sport-500"
                />
              </div>
              <button
                type="submit"
                disabled={verifying || !scanRef.trim()}
                className="px-5 py-2.5 rounded-xl bg-sport-500 hover:bg-sport-400 text-black font-extrabold text-xs shadow-glow-sm transition disabled:opacity-40"
              >
                {verifying ? 'Checking...' : 'Verify & Check-In'}
              </button>
            </form>
          </div>

          {/* Key Metrics */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="bg-[#111815] border border-[#1e2923] p-4 rounded-2xl flex items-center justify-between">
              <div>
                <span className="text-[10px] text-slate-400 font-bold uppercase">Owned Venues</span>
                <p className="text-xl sm:text-2xl font-black text-white mt-0.5">{venues.length}</p>
              </div>
              <div className="p-2.5 rounded-xl bg-[#16201b] text-sport-400">
                <Building2 className="w-5 h-5" />
              </div>
            </div>

            <div className="bg-[#111815] border border-[#1e2923] p-4 rounded-2xl flex items-center justify-between">
              <div>
                <span className="text-[10px] text-slate-400 font-bold uppercase">Total Bookings</span>
                <p className="text-xl sm:text-2xl font-black text-white mt-0.5">{bookings.length}</p>
              </div>
              <div className="p-2.5 rounded-xl bg-[#16201b] text-blue-400">
                <Calendar className="w-5 h-5" />
              </div>
            </div>

            <div className="bg-[#111815] border border-[#1e2923] p-4 rounded-2xl flex items-center justify-between">
              <div>
                <span className="text-[10px] text-slate-400 font-bold uppercase">Customer Paid</span>
                <p className="text-xl sm:text-2xl font-black text-sport-400 mt-0.5">₹{totalRevenue}</p>
              </div>
              <div className="p-2.5 rounded-xl bg-[#16201b] text-sport-400">
                <IndianRupee className="w-5 h-5" />
              </div>
            </div>

            <div className="bg-[#111815] border border-[#1e2923] p-4 rounded-2xl flex items-center justify-between">
              <div>
                <span className="text-[10px] text-slate-400 font-bold uppercase">Your Turf Share</span>
                <p className="text-xl sm:text-2xl font-black text-white mt-0.5">₹{totalTurfEarnings}</p>
              </div>
              <div className="p-2.5 rounded-xl bg-[#16201b] text-emerald-400">
                <Wallet className="w-5 h-5" />
              </div>
            </div>
          </div>

          {/* Method 1: Platform Commission & Auto-Lock Security Banner */}
          {venues.some(v => (v.unpaidCommission || 0) > 0 || v.isCommissionBlocked) && (
            <div className={`p-4 rounded-2xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-lg ${
              venues.some(v => v.isCommissionBlocked)
                ? 'bg-rose-950/40 border-rose-800 text-rose-200'
                : 'bg-[#16201b] border-sport-500/40 text-slate-200'
            }`}>
              <div className="flex items-start space-x-3">
                <div className={`p-2 rounded-xl mt-0.5 flex-shrink-0 ${
                  venues.some(v => v.isCommissionBlocked) ? 'bg-rose-900/50 text-rose-300' : 'bg-sport-500/20 text-sport-400'
                }`}>
                  {venues.some(v => v.isCommissionBlocked) ? <ShieldAlert className="w-5 h-5" /> : <Wallet className="w-5 h-5" />}
                </div>
                <div>
                  <h4 className="text-sm font-bold text-white flex items-center space-x-2">
                    <span>Platform 5% Commission Accrued: ₹{totalCommissionAccrued}</span>
                    {venues.some(v => v.isCommissionBlocked) && (
                      <span className="text-[9px] bg-rose-900 text-rose-200 px-2 py-0.5 rounded font-extrabold uppercase">
                        SLOTS AUTO-PAUSED (THRESHOLD EXCEEDED)
                      </span>
                    )}
                  </h4>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Customers pay ₹1,050 directly to your UPI. You keep your full ₹1,000 court fee. Please forward the ₹50 platform fee to Book My Game before your security threshold (₹{venues[0]?.commissionThreshold || 300}) to keep slots live!
                  </p>
                </div>
              </div>
              <button
                onClick={() => {
                  const target = venues.find(v => (v.unpaidCommission || 0) > 0) || venues[0];
                  if (target) handleOpenSettle(target);
                }}
                className="px-4 py-2 rounded-xl bg-sport-500 hover:bg-sport-400 text-black font-extrabold text-xs shadow-glow transition self-start sm:self-center whitespace-nowrap active:scale-95"
              >
                Settle 5% Commission
              </button>
            </div>
          )}

          {/* Your Venues List with Receiving UPI Management */}
          <div className="bg-[#111815] border border-[#1e2923] rounded-2xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-black text-white uppercase tracking-tight">Your Listed Venues</h3>
                <p className="text-[11px] text-slate-400">Players scan your venue UPI directly to deposit 100% into your bank</p>
              </div>
              <button
                onClick={() => {
                  triggerHaptic();
                  handleOpenCreateVenue();
                }}
                className="px-3 py-1.5 rounded-xl bg-sport-500 hover:bg-sport-400 text-black font-extrabold text-xs shadow-glow-sm transition flex items-center space-x-1"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Register Turf</span>
              </button>
            </div>
            
            {venues.length === 0 ? (
              <div className="py-8 text-center space-y-3 bg-[#0a0f0d] border border-dashed border-[#1e2923] rounded-2xl p-6">
                <div className="w-12 h-12 rounded-2xl bg-sport-500/10 border border-sport-500/30 text-sport-400 flex items-center justify-center mx-auto">
                  <Building2 className="w-6 h-6" />
                </div>
                <h4 className="text-sm font-bold text-white uppercase">No Turfs Registered Under Your Account Yet</h4>
                <p className="text-xs text-slate-400 max-w-sm mx-auto">
                  Register your authentic sports turf with photos, verified ownership proof &amp; receiving UPI. Once approved by an Administrator, it goes live!
                </p>
                <button
                  onClick={() => {
                    triggerHaptic();
                    handleOpenCreateVenue();
                  }}
                  className="px-5 py-2.5 rounded-xl bg-sport-500 hover:bg-sport-400 text-black font-extrabold text-xs shadow-glow transition active:scale-95"
                >
                  + Register Your First Turf Now
                </button>
              </div>
            ) : (
              <div className="divide-y divide-[#1e2923]">
                {venues.map((venue) => {
                  const verStatus = venue.verificationStatus || (venue.isVerified ? 'verified' : 'pending');
                  return (
                  <div key={venue.id} className="py-4 space-y-2">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div>
                        <div className="flex items-center flex-wrap gap-1.5">
                          <h4 className="text-sm font-bold text-white">{venue.name}</h4>
                          <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full uppercase ${
                            verStatus === 'verified'
                              ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                              : verStatus === 'rejected'
                              ? 'bg-rose-950/60 text-rose-300 border border-rose-800'
                              : 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                          }`}>
                            {verStatus === 'verified' ? 'Admin Verified' : verStatus === 'rejected' ? 'Rejected' : 'Pending Verification'}
                          </span>
                          <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                            venue.isCommissionBlocked
                              ? 'bg-rose-950 border border-rose-800 text-rose-400'
                              : venue.isActive
                              ? 'bg-sport-500/10 text-sport-400'
                              : 'bg-slate-800 text-slate-500'
                          }`}>
                            {venue.isCommissionBlocked ? 'Locked (Unpaid Commission)' : venue.isActive ? 'Live' : 'Paused'}
                          </span>
                        </div>
                        <span className="text-xs text-slate-400 block mt-0.5">
                          {venue.area}, Kurnool • ₹{venue.pricePerHour}/hr ({venue.openHour}:00–{venue.closeHour}:00)
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
                        <button
                          onClick={() => {
                            if (expandedResourcesVenueId === venue.id) {
                              setExpandedResourcesVenueId(null);
                            } else {
                              setExpandedResourcesVenueId(venue.id);
                              setNewResourcePrice(venue.pricePerHour);
                              setNewResourceWeekendPrice(
                                venue.weekendPricePerHour ? String(venue.weekendPricePerHour) : ''
                              );
                              setNewResourceWithLightsPrice(
                                venue.withLightsPricePerHour ? String(venue.withLightsPricePerHour) : ''
                              );
                              setNewResourceWeekendWithLightsPrice(
                                venue.weekendWithLightsPricePerHour ? String(venue.weekendWithLightsPricePerHour) : ''
                              );
                              setNewResourceSport(venue.sports?.[0] || 'cricket');
                            }
                          }}
                          className="px-3 py-1.5 rounded-xl text-xs font-bold bg-[#16201b] text-emerald-300 border border-emerald-500/30 hover:border-emerald-400 transition flex items-center space-x-1"
                        >
                          <Layers className="w-3 h-3" />
                          <span>Courts / Nets ({venue.resources?.length || 1})</span>
                        </button>
                        <button
                          onClick={() => handleOpenEditVenue(venue)}
                          className="px-3 py-1.5 rounded-xl text-xs font-bold bg-[#16201b] text-slate-200 border border-[#1e2923] hover:border-sport-500/40 transition flex items-center space-x-1"
                        >
                          <Edit2 className="w-3 h-3 text-sport-400" />
                          <span>Edit</span>
                        </button>
                        <button
                          onClick={() => handleOpenSettle(venue)}
                          className="px-3 py-1.5 rounded-xl text-xs font-bold bg-[#16201b] text-sport-400 border border-sport-500/30 hover:border-sport-500/60 transition"
                        >
                          Settle ₹{venue.unpaidCommission || 0}
                        </button>
                        <button
                          onClick={() => handleToggleActive(venue.id)}
                          disabled={verStatus !== 'verified' || Boolean(venue.isCommissionBlocked)}
                          className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition disabled:opacity-40 ${
                            venue.isActive
                              ? 'bg-rose-950/40 text-rose-300 border-rose-800/60 hover:bg-rose-900/50'
                              : 'bg-sport-500 text-black border-sport-400'
                          }`}
                        >
                          {venue.isActive ? 'Pause' : 'Activate'}
                        </button>
                        <button
                          onClick={() => handleDeleteVenue(venue)}
                          className="p-1.5 rounded-xl text-xs bg-rose-950/30 text-rose-400 border border-rose-900/50 hover:bg-rose-900/50 transition"
                          title="Delete Facility"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* Turf Owner UPI Address Config */}
                    <div className="p-2.5 rounded-xl bg-[#0a0f0d] border border-[#1e2923] flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                      <div className="flex items-center space-x-2">
                        <span className="text-slate-500 font-mono text-[11px]">Direct Payment UPI:</span>
                        {editingUpiVenueId === venue.id ? (
                          <input
                            type="text"
                            value={editUpiValue}
                            onChange={(e) => setEditUpiValue(e.target.value)}
                            placeholder="e.g. yourname@okaxis"
                            className="px-2 py-1 rounded-lg bg-[#16201b] border border-sport-500 text-white font-mono text-xs focus:outline-none"
                          />
                        ) : (
                          <span className="font-mono font-bold text-sport-400 bg-sport-500/10 px-2 py-0.5 rounded border border-sport-500/20">
                            {venue.ownerUpiId || 'bookmygame@upi'}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center space-x-2">
                        {editingUpiVenueId === venue.id ? (
                          <>
                            <button
                              onClick={() => handleSaveUpi(venue.id)}
                              disabled={savingUpi}
                              className="px-2.5 py-1 rounded-lg bg-sport-500 text-black font-bold text-[11px]"
                            >
                              {savingUpi ? 'Saving...' : 'Save'}
                            </button>
                            <button
                              onClick={() => setEditingUpiVenueId(null)}
                              className="px-2 py-1 rounded-lg bg-slate-800 text-slate-300 text-[11px]"
                            >
                              Cancel
                            </button>
                          </>
                        ) : (
                          <button
                            onClick={() => handleStartEditUpi(venue)}
                            className="flex items-center space-x-1 text-slate-400 hover:text-white text-[11px]"
                          >
                            <Edit2 className="w-3 h-3" />
                            <span>Change UPI</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Multi-Resource Manager Panel (Courts / Nets / Turfs) */}
                    {expandedResourcesVenueId === venue.id && (
                      <div className="p-3.5 rounded-2xl bg-[#0a0f0d] border border-emerald-500/30 space-y-3 mt-2">
                        <div className="flex items-center justify-between flex-wrap gap-2">
                          <div>
                            <h5 className="text-xs font-black text-white uppercase tracking-tight flex items-center space-x-1.5">
                              <Layers className="w-3.5 h-3.5 text-sport-400" />
                              <span>Manage Bookable Resources — {venue.name}</span>
                            </h5>
                            <p className="text-[10px] text-slate-400">
                              Each net, court, or turf has independent slot availability, pricing, and maintenance state.
                            </p>
                          </div>
                        </div>

                        <div className="space-y-2">
                          {(venue.resources || []).map((resItem) => {
                            const isEditing = editingResourceId === resItem.id;
                            const isMaint = resItem.status === 'maintenance';
                            const isDisabled = resItem.status === 'disabled' || (!resItem.isActive && !isMaint);

                            return (
                              <div
                                key={resItem.id}
                                className="p-3 rounded-xl bg-[#111815] border border-[#1e2923] space-y-2"
                              >
                                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                                  {isEditing ? (
                                    <div className="flex flex-wrap items-center gap-2 flex-1">
                                      <input
                                        type="text"
                                        value={editResName}
                                        onChange={(e) => setEditResName(e.target.value)}
                                        placeholder="Resource Name"
                                        className="px-2.5 py-1 rounded-lg bg-[#0a0f0d] border border-sport-500 text-xs text-white"
                                      />
                                      <select
                                        value={editResSport}
                                        onChange={(e) => setEditResSport(e.target.value)}
                                        className="px-2.5 py-1 rounded-lg bg-[#0a0f0d] border border-[#1e2923] text-xs text-sport-300 capitalize"
                                      >
                                        {(venue.sports || ['cricket']).map((sp) => (
                                          <option key={sp} value={sp}>{sp}</option>
                                        ))}
                                      </select>
                                      <input
                                        type="number"
                                        value={editResPrice}
                                        onChange={(e) => setEditResPrice(Number(e.target.value))}
                                        placeholder="₹/hr"
                                        className="w-24 px-2.5 py-1 rounded-lg bg-[#0a0f0d] border border-[#1e2923] text-xs text-white"
                                      />
                                      <input
                                        type="number"
                                        value={editResWkPrice}
                                        onChange={(e) => setEditResWkPrice(e.target.value)}
                                        placeholder="Weekend ₹"
                                        className="w-24 px-2.5 py-1 rounded-lg bg-[#0a0f0d] border border-[#1e2923] text-xs text-white"
                                      />
                                      <input
                                        type="number"
                                        value={editResLightsPrice}
                                        onChange={(e) => setEditResLightsPrice(e.target.value)}
                                        placeholder="Lights ₹"
                                        className="w-24 px-2.5 py-1 rounded-lg bg-[#0a0f0d] border border-[#1e2923] text-xs text-amber-200"
                                      />
                                      <input
                                        type="number"
                                        value={editResWkLightsPrice}
                                        onChange={(e) => setEditResWkLightsPrice(e.target.value)}
                                        placeholder="Wknd+Lights ₹"
                                        className="w-28 px-2.5 py-1 rounded-lg bg-[#0a0f0d] border border-[#1e2923] text-xs text-amber-200"
                                      />
                                      <button
                                        type="button"
                                        disabled={savingResource}
                                        onClick={() => handleSaveResourceEdit(venue.id, resItem.id)}
                                        className="px-2.5 py-1 rounded-lg bg-sport-500 text-black font-bold text-[11px]"
                                      >
                                        Save
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setEditingResourceId(null)}
                                        className="px-2 py-1 rounded-lg bg-slate-800 text-slate-300 text-[11px]"
                                      >
                                        Cancel
                                      </button>
                                    </div>
                                  ) : (
                                    <div>
                                      <div className="flex items-center space-x-2">
                                        <span className="text-xs font-black text-white">{resItem.name}</span>
                                        <span
                                          className={`text-[10px] font-bold px-2 py-0.5 rounded-full uppercase ${
                                            isMaint
                                              ? 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                                              : isDisabled
                                              ? 'bg-slate-800 text-slate-400'
                                              : 'bg-sport-500/15 text-sport-400 border border-sport-500/30'
                                          }`}
                                        >
                                          {isMaint ? 'Maintenance' : isDisabled ? 'Disabled' : 'Active'}
                                        </span>
                                        {resItem.sportSlug && (
                                          <span className="text-[10px] text-slate-400 capitalize">({resItem.sportSlug})</span>
                                        )}
                                      </div>
                                      <div className="text-[11px] text-slate-400 mt-0.5 flex flex-wrap items-center gap-x-2">
                                        <span>No Lights: <strong className="text-white">₹{resItem.pricePerHour}</strong> (Wknd <strong className="text-sport-400">₹{resItem.weekendPricePerHour ?? resItem.pricePerHour}</strong>)</span>
                                        {(resItem.withLightsPricePerHour || resItem.weekendWithLightsPricePerHour) && (
                                          <span>• With Lights: <strong className="text-amber-300">₹{resItem.withLightsPricePerHour ?? resItem.pricePerHour}</strong> (Wknd <strong className="text-amber-200">₹{resItem.weekendWithLightsPricePerHour ?? resItem.withLightsPricePerHour ?? resItem.weekendPricePerHour ?? resItem.pricePerHour}</strong>)</span>
                                        )}
                                        {isMaint && resItem.maintenanceReason && (
                                          <span className="text-amber-300">• {resItem.maintenanceReason}</span>
                                        )}
                                      </div>
                                      {Array.isArray(resItem.maintenanceWindows) && resItem.maintenanceWindows.length > 0 && (
                                        <div className="flex flex-wrap gap-1 mt-1">
                                          {resItem.maintenanceWindows.map((mw) => (
                                            <span
                                              key={mw.id}
                                              className="inline-flex items-center space-x-1 text-[10px] px-2 py-0.5 rounded bg-amber-950/50 border border-amber-800/50 text-amber-300"
                                            >
                                              <span>
                                                Maint: {mw.date} ({mw.startHour}:00–{mw.endHour}:00)
                                              </span>
                                              <button
                                                type="button"
                                                onClick={() =>
                                                  api
                                                    .setResourceMaintenance(venue.id, resItem.id, { removeWindowId: mw.id })
                                                    .then(() => onRefreshData())
                                                }
                                                className="text-rose-400 hover:text-rose-200 ml-1"
                                                title="Remove Maintenance Window"
                                              >
                                                ×
                                              </button>
                                            </span>
                                          ))}
                                        </div>
                                      )}
                                    </div>
                                  )}

                                  {!isEditing && (
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setEditingResourceId(resItem.id);
                                          setEditResName(resItem.name);
                                          setEditResSport(resItem.sportSlug || venue.sports?.[0] || 'cricket');
                                          setEditResPrice(resItem.pricePerHour);
                                          setEditResWkPrice(resItem.weekendPricePerHour ? String(resItem.weekendPricePerHour) : '');
                                          setEditResLightsPrice(resItem.withLightsPricePerHour ? String(resItem.withLightsPricePerHour) : '');
                                          setEditResWkLightsPrice(resItem.weekendWithLightsPricePerHour ? String(resItem.weekendWithLightsPricePerHour) : '');
                                        }}
                                        className="px-2 py-1 rounded-lg bg-[#16201b] text-slate-300 border border-[#1e2923] hover:border-sport-500/40 text-[10px] font-bold"
                                      >
                                        Edit
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => handleToggleResourceStatus(venue.id, resItem.id)}
                                        className={`px-2 py-1 rounded-lg text-[10px] font-bold border ${
                                          resItem.isActive && resItem.status === 'active'
                                            ? 'bg-rose-950/40 text-rose-300 border-rose-800/50'
                                            : 'bg-sport-500 text-black border-sport-400'
                                        }`}
                                      >
                                        {resItem.isActive && resItem.status === 'active' ? 'Disable' : 'Enable'}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => handleToggleResourceMaintenance(venue.id, resItem)}
                                        className={`px-2 py-1 rounded-lg text-[10px] font-bold border flex items-center space-x-1 ${
                                          isMaint
                                            ? 'bg-emerald-500 text-black border-emerald-400'
                                            : 'bg-amber-950/40 text-amber-300 border-amber-700/50'
                                        }`}
                                      >
                                        <Wrench className="w-2.5 h-2.5" />
                                        <span>{isMaint ? 'End Maint.' : 'Maintenance'}</span>
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setMaintWindowResourceId(maintWindowResourceId === resItem.id ? null : resItem.id)
                                        }
                                        className="px-2 py-1 rounded-lg bg-[#16201b] text-amber-300 border border-amber-700/40 text-[10px] font-bold"
                                      >
                                        + Maint. Slot
                                      </button>
                                      {(venue.resources?.length || 0) > 1 && (
                                        <button
                                          type="button"
                                          onClick={() => handleDeleteResource(venue.id, resItem)}
                                          className="p-1 rounded-lg bg-rose-950/30 text-rose-400 border border-rose-900/40"
                                          title="Delete Resource"
                                        >
                                          <Trash2 className="w-3 h-3" />
                                        </button>
                                      )}
                                    </div>
                                  )}
                                </div>

                                {maintWindowResourceId === resItem.id && (
                                  <div className="pt-2 border-t border-[#1e2923] flex flex-wrap items-center gap-2 text-[11px]">
                                    <input
                                      type="date"
                                      value={maintWinDate}
                                      min={getIstDateStr()}
                                      onChange={(e) => setMaintWinDate(e.target.value)}
                                      className="px-2 py-1 rounded-lg bg-[#0a0f0d] border border-[#1e2923] text-white"
                                    />
                                    <input
                                      type="number"
                                      min={venue.openHour}
                                      max={venue.closeHour - 1}
                                      value={maintWinStart}
                                      onChange={(e) => setMaintWinStart(Number(e.target.value))}
                                      className="w-16 px-2 py-1 rounded-lg bg-[#0a0f0d] border border-[#1e2923] text-white"
                                      title="Start Hour"
                                    />
                                    <span className="text-slate-400">to</span>
                                    <input
                                      type="number"
                                      min={venue.openHour + 1}
                                      max={venue.closeHour}
                                      value={maintWinEnd}
                                      onChange={(e) => setMaintWinEnd(Number(e.target.value))}
                                      className="w-16 px-2 py-1 rounded-lg bg-[#0a0f0d] border border-[#1e2923] text-white"
                                      title="End Hour"
                                    />
                                    <input
                                      type="text"
                                      value={maintReasonInput}
                                      onChange={(e) => setMaintReasonInput(e.target.value)}
                                      placeholder="Reason"
                                      className="flex-1 min-w-[140px] px-2 py-1 rounded-lg bg-[#0a0f0d] border border-[#1e2923] text-white"
                                    />
                                    <button
                                      type="button"
                                      disabled={savingResource}
                                      onClick={() => handleAddMaintenanceWindow(venue.id, resItem.id)}
                                      className="px-2.5 py-1 rounded-lg bg-amber-500 text-black font-bold"
                                    >
                                      Block Maintenance Hours
                                    </button>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>

                        {/* Add New Resource Form */}
                        <div className="pt-2 border-t border-[#1e2923] grid grid-cols-1 sm:grid-cols-4 gap-2 items-center">
                          <input
                            type="text"
                            value={newResourceName}
                            onChange={(e) => setNewResourceName(e.target.value)}
                            placeholder="New e.g. Net 2 / Court 2"
                            className="sm:col-span-2 px-3 py-1.5 rounded-xl bg-[#111815] border border-[#1e2923] text-xs text-white"
                          />
                          <select
                            value={newResourceSport || venue.sports?.[0] || 'cricket'}
                            onChange={(e) => setNewResourceSport(e.target.value)}
                            className="px-3 py-1.5 rounded-xl bg-[#111815] border border-[#1e2923] text-xs text-sport-300 capitalize"
                          >
                            {(venue.sports || ['cricket']).map((sp) => (
                              <option key={sp} value={sp}>{sp}</option>
                            ))}
                          </select>
                          <button
                            type="button"
                            disabled={savingResource}
                            onClick={() => handleAddResource(venue)}
                            className="px-3 py-1.5 rounded-xl bg-sport-500 hover:bg-sport-400 text-black font-extrabold text-xs flex items-center justify-center space-x-1"
                          >
                            <Plus className="w-3.5 h-3.5" />
                            <span>Add Resource</span>
                          </button>
                          <input
                            type="number"
                            value={newResourcePrice}
                            onChange={(e) => setNewResourcePrice(Number(e.target.value))}
                            placeholder="Weekday No Lights ₹"
                            className="px-3 py-1.5 rounded-xl bg-[#111815] border border-[#1e2923] text-xs text-white"
                          />
                          <input
                            type="number"
                            value={newResourceWeekendPrice}
                            onChange={(e) => setNewResourceWeekendPrice(e.target.value)}
                            placeholder="Weekend No Lights ₹"
                            className="px-3 py-1.5 rounded-xl bg-[#111815] border border-[#1e2923] text-xs text-white"
                          />
                          <input
                            type="number"
                            value={newResourceWithLightsPrice}
                            onChange={(e) => setNewResourceWithLightsPrice(e.target.value)}
                            placeholder="Weekday Lights ₹"
                            className="px-3 py-1.5 rounded-xl bg-[#111815] border border-[#1e2923] text-xs text-amber-200"
                          />
                          <input
                            type="number"
                            value={newResourceWeekendWithLightsPrice}
                            onChange={(e) => setNewResourceWeekendWithLightsPrice(e.target.value)}
                            placeholder="Weekend Lights ₹"
                            className="px-3 py-1.5 rounded-xl bg-[#111815] border border-[#1e2923] text-xs text-amber-200"
                          />
                        </div>
                      </div>
                    )}

                  </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* 5% Commission Ledger & Weekend Settlement Report Card */}
          <div className="bg-[#111815] border border-[#1e2923] rounded-2xl p-5 space-y-4">
            <div className="flex items-center justify-between flex-wrap gap-3">
              <div className="flex items-center space-x-2">
                <Wallet className="w-5 h-5 text-sport-400" />
                <div>
                  <h3 className="text-sm font-black text-white uppercase tracking-tight">5% Commission &amp; Weekend Settlement Report</h3>
                  <p className="text-[11px] text-slate-400">Traceable commission accruals, reversals &amp; partner settlements</p>
                </div>
              </div>
              <button
                type="button"
                onClick={loadCommissionReport}
                disabled={loadingCommission}
                className="px-3 py-1.5 rounded-xl text-xs font-bold bg-[#16201b] text-sport-400 border border-sport-500/30 hover:border-sport-500/60 transition disabled:opacity-40"
              >
                {loadingCommission ? 'Refreshing...' : 'Refresh Ledger'}
              </button>
            </div>

            {commissionReport && (
              <div className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                  <div className="p-3 rounded-xl bg-[#0a0f0d] border border-[#1e2923]">
                    <span className="text-[10px] uppercase font-bold text-slate-500 block">Weekend Paid Bookings</span>
                    <span className="text-lg font-black text-white">{commissionReport.weekendReport?.bookingsCount || 0}</span>
                  </div>
                  <div className="p-3 rounded-xl bg-[#0a0f0d] border border-[#1e2923]">
                    <span className="text-[10px] uppercase font-bold text-slate-500 block">Weekend Turf Earnings</span>
                    <span className="text-lg font-black text-emerald-400">₹{commissionReport.weekendReport?.turfEarnings || 0}</span>
                  </div>
                  <div className="p-3 rounded-xl bg-[#0a0f0d] border border-[#1e2923]">
                    <span className="text-[10px] uppercase font-bold text-slate-500 block">Weekend 5% Fee</span>
                    <span className="text-lg font-black text-amber-300">₹{commissionReport.weekendReport?.platformCommission || 0}</span>
                  </div>
                </div>

                {Array.isArray(commissionReport.settlements) && commissionReport.settlements.length > 0 && (
                  <div className="space-y-1.5">
                    <span className="text-[10px] font-black uppercase text-slate-400">Settlement History</span>
                    <div className="space-y-1 max-h-40 overflow-y-auto">
                      {commissionReport.settlements.slice(0, 5).map((stl: any) => (
                        <div key={stl.id} className="p-2.5 rounded-xl bg-[#0a0f0d] border border-[#1e2923] flex items-center justify-between text-xs">
                          <span>
                            <strong className="text-white">{stl.venueName}</strong> • Ref <code className="text-sport-400">{stl.reference}</code>
                          </span>
                          <span className="text-emerald-400 font-bold">₹{stl.amount} ({new Date(stl.settledAt).toLocaleDateString()})</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Offline / Walk-in Slot Blocker Card */}
          <div className="bg-[#111815] border border-[#1e2923] rounded-2xl p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center space-x-2">
                <Ban className="w-5 h-5 text-amber-400" />
                <div>
                  <h3 className="text-sm font-black text-white uppercase tracking-tight">Offline &amp; Walk-in Slot Blocker</h3>
                  <p className="text-[11px] text-slate-400">Block slots for cash walk-ins, private tournaments, or court maintenance</p>
                </div>
              </div>

              {/* Venue, Resource & Date Pickers */}
              <div className="flex flex-wrap items-center gap-2">
                {venues.length > 1 && (
                  <select
                    value={blockVenueId}
                    onChange={(e) => setBlockVenueId(e.target.value)}
                    className="px-2.5 py-1.5 rounded-xl bg-[#0a0f0d] border border-[#1e2923] text-xs text-white focus:outline-none focus:border-sport-500"
                  >
                    {venues.map((v) => (
                      <option key={v.id} value={v.id}>{v.name}</option>
                    ))}
                  </select>
                )}
                {((venues.find((v) => v.id === blockVenueId)?.resources?.length || 0) > 0) && (
                  <select
                    value={blockResourceId}
                    onChange={(e) => setBlockResourceId(e.target.value)}
                    className="px-2.5 py-1.5 rounded-xl bg-[#0a0f0d] border border-[#1e2923] text-xs text-sport-300 font-bold focus:outline-none focus:border-sport-500"
                  >
                    {(venues.find((v) => v.id === blockVenueId)?.resources || []).map((r) => (
                      <option key={r.id} value={r.id}>{r.name}</option>
                    ))}
                  </select>
                )}
                <input
                  type="date"
                  value={blockDate}
                  min={getIstDateStr()}
                  onChange={(e) => setBlockDate(e.target.value)}
                  className="px-2.5 py-1.5 rounded-xl bg-[#0a0f0d] border border-[#1e2923] text-xs text-white focus:outline-none focus:border-sport-500"
                />
              </div>
            </div>

            {/* Notification message */}
            {slotActionMessage && (
              <div className="p-3 rounded-xl bg-sport-500/10 border border-sport-500/40 text-sport-400 text-xs flex items-center space-x-2 animate-in fade-in">
                <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
                <span>{slotActionMessage}</span>
              </div>
            )}

            {loadingSlotMatrix ? (
              <div className="py-8 text-center text-xs text-slate-400">Loading live court schedule...</div>
            ) : slotMatrix.length === 0 ? (
              <p className="text-xs text-slate-500 py-3 text-center">No operating slots for this date.</p>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2.5">
                {slotMatrix.map((slot) => {
                  const blocked = blockedBookings.find(b => slot.hour >= b.startHour && slot.hour < b.endHour);
                  const isBlockedByOwner = !!blocked;

                  return (
                    <div
                      key={slot.hour}
                      className={`p-3 rounded-xl border flex flex-col justify-between transition ${
                        isBlockedByOwner
                          ? 'bg-amber-950/20 border-amber-800/60'
                          : slot.isBooked
                          ? 'bg-slate-900/60 border-slate-800'
                          : 'bg-[#16201b] border-[#1e2923]'
                      }`}
                    >
                      <div>
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-bold text-white">{slot.timeString}</span>
                          {isBlockedByOwner ? (
                            <span className="text-[9px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-400 font-extrabold uppercase">
                              BLOCKED
                            </span>
                          ) : slot.isBooked ? (
                            <span className="text-[9px] px-1.5 py-0.5 rounded bg-blue-500/20 text-blue-400 font-bold uppercase">
                              ONLINE
                            </span>
                          ) : (
                            <span className="text-[9px] px-1.5 py-0.5 rounded bg-sport-500/20 text-sport-400 font-bold uppercase">
                              OPEN
                            </span>
                          )}
                        </div>
                        <span className="text-[10px] text-slate-400 block mt-0.5">
                          {isBlockedByOwner ? (blocked.blockReason || 'Offline Cash Booking') : slot.isBooked ? 'Customer Booked' : `₹${slot.price}/hr`}
                        </span>
                      </div>

                      <div className="pt-2.5 mt-2 border-t border-[#1e2923]/60">
                        {isBlockedByOwner ? (
                          <button
                            onClick={() => handleExecuteUnblock(blocked.id)}
                            className="w-full py-1 rounded-lg bg-sport-500 hover:bg-sport-400 text-black font-extrabold text-[11px] transition shadow-glow-sm"
                          >
                            Unblock Slot
                          </button>
                        ) : slot.isBooked ? (
                          <span className="text-[10px] text-slate-500 italic block text-center">Locked by player</span>
                        ) : (
                          <button
                            onClick={() => setBlockingHour(slot.hour)}
                            className="w-full py-1 rounded-lg bg-amber-500/20 text-amber-300 hover:bg-amber-500 hover:text-black font-bold text-[11px] border border-amber-500/40 transition"
                          >
                            Block (Cash/Maint)
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Quick Modal to Choose Block Reason */}
          {blockingHour !== null && (
            <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in">
              <div className="bg-[#111815] border border-[#1e2923] p-5 rounded-2xl max-w-sm w-full space-y-4 shadow-2xl">
                <div className="flex items-center justify-between">
                  <h4 className="text-sm font-black text-white uppercase tracking-tight flex items-center space-x-2">
                    <Ban className="w-4 h-4 text-amber-400" />
                    <span>Block Slot: {blockingHour}:00 - {blockingHour + 1}:00</span>
                  </h4>
                  <button onClick={() => setBlockingHour(null)} className="text-slate-400 hover:text-white">
                    <X className="w-4 h-4" />
                  </button>
                </div>
                <p className="text-xs text-slate-400">
                  Select the reason why this slot cannot be booked by online players on {blockDate}:
                </p>
                <div className="space-y-2">
                  {['Walk-in Cash Booking', 'Turf / Net Maintenance', 'Private Tournament / Event', 'Owner Personal Use'].map((r) => (
                    <button
                      key={r}
                      type="button"
                      onClick={() => setBlockReason(r)}
                      className={`w-full p-2.5 rounded-xl text-xs font-semibold text-left border transition ${
                        blockReason === r
                          ? 'bg-amber-500/20 text-amber-300 border-amber-500'
                          : 'bg-[#0a0f0d] text-slate-300 border-[#1e2923] hover:border-slate-700'
                      }`}
                    >
                      {r}
                    </button>
                  ))}
                </div>
                <div className="flex space-x-2 pt-2">
                  <button
                    type="button"
                    onClick={handleExecuteBlock}
                    className="flex-1 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-black font-extrabold text-xs transition shadow-glow-sm"
                  >
                    Confirm Block
                  </button>
                  <button
                    type="button"
                    onClick={() => setBlockingHour(null)}
                    className="px-4 py-2.5 rounded-xl bg-[#16201b] text-slate-300 border border-[#1e2923] text-xs font-bold"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Customer Reservations Table (Filterable Per Venue & Per Resource) */}
          <div className="bg-[#111815] border border-[#1e2923] rounded-2xl p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <h3 className="text-sm font-black text-white uppercase tracking-tight">Customer Reservations</h3>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={bookingVenueFilter}
                  onChange={(e) => {
                    setBookingVenueFilter(e.target.value);
                    setBookingResourceFilter('all');
                  }}
                  className="px-2.5 py-1.5 rounded-xl bg-[#0a0f0d] border border-[#1e2923] text-xs text-white focus:outline-none focus:border-sport-500"
                >
                  <option value="all">All Venues</option>
                  {venues.map((v) => (
                    <option key={v.id} value={v.id}>{v.name}</option>
                  ))}
                </select>
                <select
                  value={bookingResourceFilter}
                  onChange={(e) => setBookingResourceFilter(e.target.value)}
                  className="px-2.5 py-1.5 rounded-xl bg-[#0a0f0d] border border-[#1e2923] text-xs text-sport-300 focus:outline-none focus:border-sport-500"
                >
                  <option value="all">All Courts / Nets</option>
                  {(bookingVenueFilter === 'all'
                    ? venues.flatMap((v) =>
                        (v.resources || []).map((r) => ({ ...r, label: `${v.name} — ${r.name}` }))
                      )
                    : (venues.find((v) => v.id === bookingVenueFilter)?.resources || []).map((r) => ({
                        ...r,
                        label: r.name,
                      }))
                  ).map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {bookings.filter(
              (b) =>
                (bookingVenueFilter === 'all' || b.venueId === bookingVenueFilter) &&
                (bookingResourceFilter === 'all' || b.resourceId === bookingResourceFilter)
            ).length === 0 ? (
              <p className="text-xs text-slate-500 py-4 text-center">No customer bookings match the selected filter.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-[#1e2923] text-slate-500 uppercase text-[10px]">
                      <th className="py-2.5">When & Slot</th>
                      <th className="py-2.5">Venue & Resource</th>
                      <th className="py-2.5">Player Info</th>
                      <th className="py-2.5">Customer Paid</th>
                      <th className="py-2.5">Turf Fee (100%)</th>
                      <th className="py-2.5">Platform Fee (5%)</th>
                      <th className="py-2.5">Status</th>
                      <th className="py-2.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1e2923]">
                    {bookings
                      .filter(
                        (b) =>
                          (bookingVenueFilter === 'all' || b.venueId === bookingVenueFilter) &&
                          (bookingResourceFilter === 'all' || b.resourceId === bookingResourceFilter)
                      )
                      .map((b) => {
                      const turfCut = b.turfEarnings || b.baseAmount || Math.round(b.amount / 1.05);
                      const platformCut = b.platformCommission || (b.amount - turfCut);

                      return (
                        <tr key={b.id} className="hover:bg-[#16201b]/50">
                          <td className="py-3">
                            <span className="font-bold text-white block">{b.date}</span>
                            <span className="text-[11px] text-sport-400">{b.startHour}:00 - {b.endHour}:00</span>
                          </td>
                          <td className="py-3 font-medium text-slate-300">
                            <span className="block">{b.venueName}</span>
                            <span className="text-[10px] font-bold text-sport-300 block">
                              {b.resourceName || 'Main Court / Turf'}
                            </span>
                            <span className={`text-[9px] font-bold ${b.withLights ? 'text-amber-300' : 'text-slate-400'}`}>
                              {b.withLights ? 'With Lights' : 'No Lights'}
                            </span>
                          </td>
                          <td className="py-3">
                            <span className="text-white block font-medium">{b.playerName}</span>
                            <div className="flex items-center space-x-1.5 mt-0.5">
                              <span className="text-[11px] text-slate-400">{b.playerPhone}</span>
                              {b.playerPhone && !b.isOwnerBlocked && (
                                <a
                                  href={`https://api.whatsapp.com/send?phone=${b.playerPhone.replace(/[^0-9]/g, '').startsWith('91') ? b.playerPhone.replace(/[^0-9]/g, '') : '91' + b.playerPhone.replace(/[^0-9]/g, '')}&text=${encodeURIComponent(`Hi ${b.playerName}, this is ${b.venueName} (Kurnool). Your slot on ${b.date} from ${b.startHour}:00 to ${b.endHour}:00 is confirmed! (Ref: ${b.bookingRef}). Let us know if you need anything before arrival.`)}`}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center space-x-1 px-1.5 py-0.5 rounded bg-emerald-950/60 text-emerald-400 border border-emerald-800/40 hover:bg-emerald-900/60 text-[10px] font-semibold transition"
                                  title="Contact Player on WhatsApp"
                                >
                                  <MessageSquare className="w-2.5 h-2.5" />
                                  <span>WhatsApp</span>
                                </a>
                              )}
                            </div>
                          </td>
                          <td className="py-3 font-black text-white">₹{b.amount}</td>
                          <td className="py-3 font-bold text-emerald-400">₹{turfCut}</td>
                          <td className="py-3 font-bold text-sport-400">₹{platformCut}</td>
                          <td className="py-3">
                            <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full uppercase ${
                              b.status === 'completed'
                                ? 'bg-blue-500/10 text-blue-400'
                                : b.status === 'cancelled' || b.status === 'expired'
                                ? 'bg-rose-500/10 text-rose-400'
                                : 'bg-sport-500/10 text-sport-400'
                            }`}>
                              {b.status}
                            </span>
                            {b.paymentStatus === 'pending_verification' && (
                              <span className="block text-[10px] text-amber-300 font-mono mt-1">
                                UTR: {b.utrReference}
                              </span>
                            )}
                          </td>
                          <td className="py-3 text-right space-x-1 whitespace-nowrap">
                            {b.paymentStatus === 'pending_verification' && b.status === 'confirmed' && (
                              <button
                                onClick={() => handleConfirmUpiPaid(b.id)}
                                className="px-2.5 py-1 rounded-lg bg-amber-500/20 text-amber-300 hover:bg-amber-400 hover:text-black font-bold text-[11px] transition"
                              >
                                Confirm UPI
                              </button>
                            )}
                            {b.status === 'confirmed' && (
                              <>
                                <button
                                  onClick={() => handleUpdateStatus(b.id, 'completed', 'paid')}
                                  className="px-2.5 py-1 rounded-lg bg-sport-500/20 text-sport-400 hover:bg-sport-500 hover:text-black font-bold text-[11px] transition"
                                >
                                  Mark Played
                                </button>
                                <button
                                  onClick={() => handleUpdateStatus(b.id, 'cancelled')}
                                  className="px-2 py-1 rounded-lg bg-rose-950/40 text-rose-400 hover:bg-rose-900/50 font-bold text-[11px] transition"
                                >
                                  Cancel
                                </button>
                              </>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

        </div>
      )}

      {/* Add Venue Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/85 backdrop-blur-md animate-in fade-in">
          <div className="bg-[#0f1512] border border-[#1e2923] w-full max-w-2xl rounded-3xl p-6 shadow-2xl overflow-y-auto max-h-[92vh] space-y-5">
            
            {/* Modal Header */}
            <div className="flex items-center justify-between pb-3 border-b border-[#1e2923]">
              <div className="flex items-center space-x-2.5">
                <div className="w-10 h-10 rounded-xl bg-sport-500/10 border border-sport-500/30 text-sport-400 flex items-center justify-center">
                  <Building2 className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-black text-white uppercase tracking-tight">
                    {editingVenue ? `Edit Facility: ${editingVenue.name}` : 'Register & Verify Sports Turf'}
                  </h3>
                  <p className="text-[11px] text-slate-400">Kurnool Official Venue Onboarding • Direct Player UPI Payments</p>
                </div>
              </div>
              <button 
                onClick={() => setShowAddModal(false)}
                className="p-1.5 rounded-xl text-slate-400 hover:text-white hover:bg-[#16201b] transition"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {error && (
              <div className="p-3.5 rounded-2xl bg-rose-950/60 border border-rose-800 text-rose-200 text-xs flex items-center space-x-2">
                <AlertCircle className="w-4 h-4 flex-shrink-0 text-rose-400" />
                <span>{error}</span>
              </div>
            )}

            <form onSubmit={handleAddVenue} className="space-y-6 text-xs">
              
              {/* SECTION 1: TURF & FACILITY DETAILS */}
              <div className="bg-[#111815] border border-[#1e2923] rounded-2xl p-4 space-y-4">
                <div className="flex items-center space-x-2 pb-2 border-b border-[#1e2923]">
                  <span className="text-base">🏟️</span>
                  <h4 className="text-xs font-black text-white uppercase tracking-wider">1. Turf & Ground Information</h4>
                </div>

                <div>
                  <label className="text-slate-300 font-bold block mb-1">Turf / Facility Name *</label>
                  <input
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. Strike Force Cricket Arena or Smashers Club"
                    className="w-full px-3 py-2.5 rounded-xl bg-[#0a0f0d] border border-[#1e2923] text-white focus:outline-none focus:border-sport-500"
                    required
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="text-slate-300 font-bold block mb-1">Area in Kurnool *</label>
                    <select
                      value={area}
                      onChange={(e) => setArea(e.target.value)}
                      className="w-full px-3 py-2.5 rounded-xl bg-[#0a0f0d] border border-[#1e2923] text-white focus:outline-none focus:border-sport-500"
                    >
                      <option value="Budhawarpet">Budhawarpet</option>
                      <option value="Joharapuram">Joharapuram</option>
                      <option value="B-Camp">B-Camp</option>
                      <option value="Gayatri Estate">Gayatri Estate</option>
                      <option value="Venkayapalli">Venkayapalli</option>
                      <option value="Collectorate Road">Collectorate Road</option>
                      <option value="Nandyal Road">Nandyal Road</option>
                      <option value="Santosh Nagar">Santosh Nagar</option>
                      <option value="Other">Other Area in Kurnool</option>
                    </select>
                  </div>

                  <div>
                    <label className="text-slate-300 font-bold block mb-1">Pitch / Surface Type *</label>
                    <input
                      type="text"
                      value={pitchType}
                      onChange={(e) => setPitchType(e.target.value)}
                      placeholder="e.g. FIFA AstroTurf, Wooden Badminton, Clay Court"
                      className="w-full px-3 py-2.5 rounded-xl bg-[#0a0f0d] border border-[#1e2923] text-white focus:outline-none focus:border-sport-500"
                    />
                  </div>
                </div>

                <div>
                  <label className="text-slate-300 font-bold block mb-1">Full Physical Address & Landmark *</label>
                  <input
                    type="text"
                    value={address}
                    onChange={(e) => setAddress(e.target.value)}
                    placeholder="e.g. Opp. Indoor Stadium, Near Reliance Smart, Joharapuram Main Road, Kurnool"
                    className="w-full px-3 py-2.5 rounded-xl bg-[#0a0f0d] border border-[#1e2923] text-white focus:outline-none focus:border-sport-500"
                    required
                  />
                </div>

                <div>
                  <label className="text-slate-300 font-bold block mb-1">Google Maps Location Link (Optional)</label>
                  <input
                    type="url"
                    value={googleMapsUrl}
                    onChange={(e) => setGoogleMapsUrl(e.target.value)}
                    placeholder="https://maps.google.com/?q=..."
                    className="w-full px-3 py-2.5 rounded-xl bg-[#0a0f0d] border border-[#1e2923] text-white focus:outline-none focus:border-sport-500"
                  />
                  <span className="text-[10px] text-slate-500 mt-0.5 block">Enables 1-click navigation for players travelling to your turf.</span>
                </div>

                {/* Sports Multi-Select */}
                <div>
                  <label className="text-slate-300 font-bold block mb-1.5">Sports Offered (Select all that apply) *</label>
                  <div className="flex flex-wrap gap-2">
                    {[
                      { slug: 'cricket', name: 'Cricket Turfs', emoji: '🏏' },
                      { slug: 'badminton', name: 'Badminton', emoji: '🏸' },
                      { slug: 'football', name: 'Football Turf', emoji: '⚽' },
                      { slug: 'pickleball', name: 'Pickleball Turfs', emoji: '🏓' },
                      { slug: 'swimming', name: 'Swimming Pool', emoji: '🏊' },
                      { slug: 'tennis', name: 'Tennis Court', emoji: '🎾' },
                      { slug: 'basketball', name: 'Basketball', emoji: '🏀' },
                    ].map((sp) => (
                      <button
                        type="button"
                        key={sp.slug}
                        onClick={() => toggleSport(sp.slug)}
                        className={`px-3 py-1.5 rounded-xl font-bold flex items-center space-x-1 border transition ${
                          sports.includes(sp.slug)
                            ? 'bg-sport-500 text-black border-sport-400 shadow-glow-sm'
                            : 'bg-[#0a0f0d] text-slate-400 border-[#1e2923] hover:text-white'
                        }`}
                      >
                        <span>{sp.emoji}</span>
                        <span>{sp.name}</span>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Pricing & Hours */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div>
                    <label className="text-slate-300 font-bold block mb-1">Weekday (No Lights) ₹/hr *</label>
                    <input
                      type="number"
                      value={pricePerHour}
                      onChange={(e) => setPricePerHour(Number(e.target.value))}
                      className="w-full px-3 py-2 rounded-xl bg-[#0a0f0d] border border-[#1e2923] text-white focus:outline-none focus:border-sport-500 font-mono"
                      required
                    />
                  </div>
                  <div>
                    <label className="text-slate-300 font-bold block mb-1">Weekend (No Lights) ₹/hr</label>
                    <input
                      type="number"
                      value={weekendPrice}
                      onChange={(e) => setWeekendPrice(Number(e.target.value))}
                      className="w-full px-3 py-2 rounded-xl bg-[#0a0f0d] border border-[#1e2923] text-white focus:outline-none focus:border-sport-500 font-mono"
                    />
                  </div>
                  <div>
                    <label className="text-amber-300 font-bold block mb-1">Weekday (With Lights) ₹/hr</label>
                    <input
                      type="number"
                      value={withLightsPrice}
                      onChange={(e) => setWithLightsPrice(e.target.value)}
                      placeholder="e.g. 800"
                      className="w-full px-3 py-2 rounded-xl bg-[#0a0f0d] border border-[#1e2923] text-amber-200 focus:outline-none focus:border-amber-400 font-mono"
                    />
                  </div>
                  <div>
                    <label className="text-amber-300 font-bold block mb-1">Weekend (With Lights) ₹/hr</label>
                    <input
                      type="number"
                      value={weekendWithLightsPrice}
                      onChange={(e) => setWeekendWithLightsPrice(e.target.value)}
                      placeholder="e.g. 950"
                      className="w-full px-3 py-2 rounded-xl bg-[#0a0f0d] border border-[#1e2923] text-amber-200 focus:outline-none focus:border-amber-400 font-mono"
                    />
                  </div>
                  <div>
                    <label className="text-slate-300 font-bold block mb-1">Opens at</label>
                    <select
                      value={openHour}
                      onChange={(e) => setOpenHour(Number(e.target.value))}
                      className="w-full px-3 py-2 rounded-xl bg-[#0a0f0d] border border-[#1e2923] text-white focus:outline-none focus:border-sport-500"
                    >
                      {[5, 6, 7, 8, 9].map((h) => (
                        <option key={h} value={h}>{h}:00 AM</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="text-slate-300 font-bold block mb-1">Closes at</label>
                    <select
                      value={closeHour}
                      onChange={(e) => setCloseHour(Number(e.target.value))}
                      className="w-full px-3 py-2 rounded-xl bg-[#0a0f0d] border border-[#1e2923] text-white focus:outline-none focus:border-sport-500"
                    >
                      {[21, 22, 23, 24].map((h) => (
                        <option key={h} value={h}>{h === 24 ? '12:00 AM (Midnight)' : `${h - 12}:00 PM`}</option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Amenities Badges */}
                <div>
                  <label className="text-slate-300 font-bold block mb-1.5">Amenities Available</label>
                  <div className="flex flex-wrap gap-1.5">
                    {[
                      'Floodlights', 'Parking', 'Drinking Water', 'Changing Rooms',
                      'Washrooms', 'Equipment Rental', 'Showers', 'Dugouts', 'Cafeteria'
                    ].map((amenity) => (
                      <button
                        type="button"
                        key={amenity}
                        onClick={() => toggleAmenity(amenity)}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-medium border transition ${
                          amenitiesList.includes(amenity)
                            ? 'bg-sport-500/20 text-sport-400 border-sport-500/40'
                            : 'bg-[#0a0f0d] text-slate-500 border-[#1e2923]'
                        }`}
                      >
                        {amenitiesList.includes(amenity) ? '✓ ' : '+ '}{amenity}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="text-slate-300 font-bold block mb-1">Facility Description / Ground Rules</label>
                  <textarea
                    rows={2}
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="e.g. Non-marking shoes mandatory for badminton. Professional floodlights for night cricket..."
                    className="w-full px-3 py-2 rounded-xl bg-[#0a0f0d] border border-[#1e2923] text-white focus:outline-none focus:border-sport-500"
                  />
                </div>
              </div>

              {/* SECTION 2: TURF PHOTOS UPLOAD */}
              <div className="bg-[#111815] border border-[#1e2923] rounded-2xl p-4 space-y-4">
                <div className="flex items-center justify-between pb-2 border-b border-[#1e2923]">
                  <div className="flex items-center space-x-2">
                    <span className="text-base">📸</span>
                    <div>
                      <h4 className="text-xs font-black text-white uppercase tracking-wider">2. Upload Photos of Turf *</h4>
                      <p className="text-[10px] text-slate-400">At least 1 photo is required. Players want to see the real playing turf.</p>
                    </div>
                  </div>
                  <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                    images.length > 0 ? 'bg-sport-500/10 text-sport-400' : 'bg-rose-950 text-rose-300'
                  }`}>
                    {images.length} photo(s) added
                  </span>
                </div>

                {/* Upload action buttons */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="flex items-center justify-center space-x-2 py-3 px-4 rounded-xl bg-sport-500/10 hover:bg-sport-500/20 border border-sport-500/40 text-sport-400 font-bold text-xs cursor-pointer transition active:scale-95 text-center">
                    <Camera className="w-4 h-4" />
                    <span>Upload from Phone / Device</span>
                    <input
                      type="file"
                      accept="image/*"
                      multiple
                      className="hidden"
                      onChange={handlePhotoUpload}
                    />
                  </label>

                  <div className="flex gap-2">
                    <input
                      type="url"
                      value={urlInput}
                      onChange={(e) => setUrlInput(e.target.value)}
                      placeholder="Or paste photo URL..."
                      className="flex-1 px-3 py-2 rounded-xl bg-[#0a0f0d] border border-[#1e2923] text-white text-xs focus:outline-none focus:border-sport-500"
                    />
                    <button
                      type="button"
                      onClick={handleAddImageUrl}
                      className="px-3 py-2 rounded-xl bg-[#16201b] hover:bg-[#1e2923] text-white font-bold text-xs border border-[#1e2923]"
                    >
                      Add
                    </button>
                  </div>
                </div>

                {/* Thumbnails Gallery */}
                {images.length > 0 ? (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
                    {images.map((img, idx) => (
                      <div key={idx} className="relative group rounded-xl overflow-hidden border border-[#1e2923] bg-black aspect-video">
                        <img src={img} alt={`Turf photo ${idx + 1}`} className="w-full h-full object-cover" />
                        <button
                          type="button"
                          onClick={() => handleRemoveImage(idx)}
                          className="absolute top-1 right-1 p-1 rounded-lg bg-black/70 text-rose-400 hover:bg-rose-950 transition"
                          title="Remove photo"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                        {idx === 0 && (
                          <span className="absolute bottom-1 left-1 text-[9px] bg-sport-500 text-black font-extrabold px-1.5 py-0.5 rounded">
                            Cover Photo
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-[11px] text-amber-400 text-center py-2 bg-amber-950/20 border border-amber-800/40 rounded-xl">
                    ⚠️ No photos added yet. Click &quot;Upload from Phone / Device&quot; to attach turf photos.
                  </p>
                )}
              </div>

              {/* SECTION 3: REAL OWNER VERIFICATION */}
              <div className="bg-[#111815] border border-[#1e2923] rounded-2xl p-4 space-y-4">
                <div className="flex items-center space-x-2 pb-2 border-b border-[#1e2923]">
                  <span className="text-base">🛡️</span>
                  <div>
                    <h4 className="text-xs font-black text-white uppercase tracking-wider">3. Real Owner Verification *</h4>
                    <p className="text-[10px] text-slate-400">Verifying that only genuine legal owners list their sports turfs.</p>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="text-slate-300 font-bold block mb-1">Owner Legal Full Name *</label>
                    <input
                      type="text"
                      value={ownerFullName}
                      onChange={(e) => setOwnerFullName(e.target.value)}
                      placeholder="e.g. Suresh Reddy"
                      className="w-full px-3 py-2 rounded-xl bg-[#0a0f0d] border border-[#1e2923] text-white focus:outline-none focus:border-sport-500"
                      required
                    />
                  </div>

                  <div>
                    <label className="text-slate-300 font-bold block mb-1">Primary Mobile Phone (+91) *</label>
                    <input
                      type="tel"
                      value={ownerPhone}
                      onChange={(e) => setOwnerPhone(e.target.value)}
                      placeholder="e.g. 9988776655"
                      className="w-full px-3 py-2 rounded-xl bg-[#0a0f0d] border border-[#1e2923] text-white focus:outline-none focus:border-sport-500 font-mono"
                      required
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="text-slate-300 font-bold block mb-1">Ownership Proof Document *</label>
                    <select
                      value={governmentIdType}
                      onChange={(e) => setGovernmentIdType(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl bg-[#0a0f0d] border border-[#1e2923] text-white focus:outline-none focus:border-sport-500"
                    >
                      <option value="Electricity Bill of Turf Facility">Electricity Bill of Turf Facility</option>
                      <option value="GST Registration Certificate">GST Registration Certificate</option>
                      <option value="Municipal Trade License">Municipal Trade License / Registration</option>
                      <option value="Aadhaar Card of Owner">Aadhaar Card of Owner</option>
                      <option value="PAN Card of Owner / Firm">PAN Card of Owner / Business</option>
                    </select>
                  </div>

                  <div>
                    <label className="text-slate-300 font-bold block mb-1">Document / Consumer Number *</label>
                    <input
                      type="text"
                      value={governmentIdNumber}
                      onChange={(e) => setGovernmentIdNumber(e.target.value)}
                      placeholder="e.g. 10-digit Consumer No. or GSTIN"
                      className="w-full px-3 py-2 rounded-xl bg-[#0a0f0d] border border-[#1e2923] text-white focus:outline-none focus:border-sport-500 font-mono"
                      required
                    />
                  </div>
                </div>

                {/* Upload proof document photo */}
                <div>
                  <label className="text-slate-300 font-bold block mb-1">Attach Photo of Electricity Bill or Certificate (Optional)</label>
                  <label className="flex items-center space-x-2 py-2 px-3 rounded-xl bg-[#0a0f0d] border border-dashed border-[#1e2923] hover:border-sport-500/40 text-slate-400 font-medium text-xs cursor-pointer transition">
                    <FileText className="w-4 h-4 text-sport-400" />
                    <span>{ownershipDocProof ? '✓ Document Attached (Change file)' : 'Click to select bill or document photo'}</span>
                    <input
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={handleDocUpload}
                    />
                  </label>
                </div>

                {/* Legal Ownership Declaration */}
                <div className="pt-2">
                  <label className="flex items-start space-x-2.5 cursor-pointer bg-[#0a0f0d] p-3 rounded-xl border border-[#1e2923]">
                    <input
                      type="checkbox"
                      checked={ownerDeclaration}
                      onChange={(e) => setOwnerDeclaration(e.target.checked)}
                      className="mt-0.5 rounded border-slate-700 text-sport-500 focus:ring-0 focus:outline-none accent-sport-500"
                      required
                    />
                    <span className="text-[11px] text-slate-300 leading-snug">
                      I solemnly declare that I am the <strong>legal owner or authorized operator</strong> of this sports venue in Kurnool. I verify that all photos, ownership numbers, and UPI details are 100% genuine. Submitting fake details will lead to immediate delisting.
                    </span>
                  </label>
                </div>
              </div>

              {/* SECTION 4: RECEIVING UPI ID & PAYMENT SETUP */}
              <div className="bg-[#111815] border border-[#1e2923] rounded-2xl p-4 space-y-4">
                <div className="flex items-center space-x-2 pb-2 border-b border-[#1e2923]">
                  <span className="text-base">💳</span>
                  <div>
                    <h4 className="text-xs font-black text-white uppercase tracking-wider">4. Receiving UPI ID (Direct Player Payments) *</h4>
                    <p className="text-[10px] text-slate-400">100% of player payments will be credited directly to your bank account.</p>
                  </div>
                </div>

                <div>
                  <label className="text-slate-300 font-bold block mb-1">
                    Your Receiving UPI ID (PhonePe / GPay / Paytm / BHIM) *
                  </label>
                  <input
                    type="text"
                    value={ownerUpiId}
                    onChange={(e) => setOwnerUpiId(e.target.value)}
                    placeholder="e.g. sureshreddy@okhdfcbank or 9988776655@ybl"
                    className="w-full px-3 py-2.5 rounded-xl bg-[#0a0f0d] border border-[#1e2923] text-white font-mono focus:outline-none focus:border-sport-500 text-xs"
                    required
                  />
                  <span className="text-[10px] text-sport-400 mt-1 block">
                    ⚡ At booking time, Book My Game generates an automated NPCI UPI QR code carrying this address. The customer scans it and funds transfer directly into your account!
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="text-slate-300 font-bold block mb-1">Backup Bank Account No. (Optional)</label>
                    <input
                      type="text"
                      value={bankAccountNumber}
                      onChange={(e) => setBankAccountNumber(e.target.value)}
                      placeholder="e.g. 50100492817291"
                      className="w-full px-3 py-2 rounded-xl bg-[#0a0f0d] border border-[#1e2923] text-white font-mono text-xs focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="text-slate-300 font-bold block mb-1">Bank IFSC Code (Optional)</label>
                    <input
                      type="text"
                      value={bankIfsc}
                      onChange={(e) => setBankIfsc(e.target.value.toUpperCase())}
                      placeholder="e.g. HDFC0001234"
                      className="w-full px-3 py-2 rounded-xl bg-[#0a0f0d] border border-[#1e2923] text-white font-mono text-xs uppercase focus:outline-none"
                    />
                  </div>
                </div>

                <div className="p-3 rounded-xl bg-[#0a0f0d] border border-sport-500/20 text-[11px] text-slate-300 space-y-1">
                  <div className="flex items-center space-x-1.5 font-bold text-white">
                    <ShieldCheck className="w-4 h-4 text-sport-400" />
                    <span>Transparent Pricing & Auto-Lock Protection:</span>
                  </div>
                  <p className="text-slate-400 leading-relaxed">
                    Customer pays Court Fee + 5% platform fee. You keep 100% of your court fee. The platform fee accumulates until reaching the ₹1,000 threshold, at which point you settle with Book My Game to keep your slots live.
                  </p>
                </div>
              </div>

              {/* Bottom Error Feedback Alert */}
              {error && (
                <div className="p-3.5 rounded-2xl bg-rose-950/80 border border-rose-800 text-rose-200 text-xs flex items-center space-x-2 shadow-lg animate-in fade-in">
                  <AlertCircle className="w-4 h-4 flex-shrink-0 text-rose-400" />
                  <span className="font-semibold">{error}</span>
                </div>
              )}

              {/* Form Action Buttons */}
              <div className="pt-2 flex justify-end space-x-3 border-t border-[#1e2923]">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="px-5 py-2.5 rounded-xl bg-[#16201b] hover:bg-[#1e2923] text-slate-300 font-bold text-xs transition"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="px-6 py-2.5 rounded-xl bg-sport-500 hover:bg-sport-400 text-black font-extrabold text-xs shadow-glow transition active:scale-95 disabled:opacity-40"
                >
                  {isSubmitting
                    ? 'Saving...'
                    : editingVenue
                    ? 'Save Facility Changes'
                    : 'Submit Turf for Admin Verification'}
                </button>
              </div>

            </form>
          </div>
        </div>
      )}

      {/* Settle Commission Modal */}
      {settleVenue && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in">
          <div className="bg-[#0f1512] border border-[#1e2923] w-full max-w-md rounded-2xl p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-[#1e2923]">
              <div className="flex items-center space-x-2">
                <Wallet className="w-5 h-5 text-sport-400" />
                <h3 className="text-base font-black text-white uppercase">Settle 5% Commission</h3>
              </div>
              <button 
                onClick={() => setSettleVenue(null)} 
                className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-[#16201b]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="text-center py-2 space-y-3">
              <span className="text-[10px] font-bold tracking-wider uppercase px-2.5 py-0.5 rounded-full bg-sport-500/10 text-sport-400 border border-sport-500/20">
                Book My Game Partner Settlement
              </span>
              <p className="text-xs text-slate-300">
                Scan with PhonePe, GPay, or Paytm to pay <strong>₹{settleAmount}</strong> (5% platform fee for {settleVenue.name}).
              </p>

              {(settleVenue.unpaidCommission || 0) <= 0 && (
                <p className="text-[11px] text-emerald-400 bg-emerald-950/40 border border-emerald-800/40 rounded-xl p-2 text-center">
                  ✓ All current commission is settled (₹0 balance). You can record an advance or close.
                </p>
              )}

              {/* Platform UPI QR Code */}
              <div className="bg-white p-3.5 rounded-2xl max-w-[200px] mx-auto shadow-glow">
                <img
                  src={`https://api.qrserver.com/v1/create-qr-code/?size=180x180&data=${encodeURIComponent(`upi://pay?pa=bookmygame@upi&pn=BookMyGame%20Platform&am=${settleAmount}.00&cu=INR&tn=Commission%20${encodeURIComponent(settleVenue.name)}`)}`}
                  alt="Platform UPI QR"
                  className="w-40 h-40 mx-auto object-contain rounded-lg"
                />
                <span className="text-[11px] font-mono font-bold text-black block mt-2">
                  bookmygame@upi
                </span>
                <span className="text-[9px] text-slate-500 block">
                  Book My Game Official Account
                </span>
              </div>
            </div>

            <form onSubmit={handleConfirmSettle} className="space-y-3 text-xs">
              <div>
                <label className="text-slate-300 font-bold block mb-1">Amount to Settle (₹)</label>
                <input
                  type="number"
                  value={settleAmount}
                  onChange={(e) => setSettleAmount(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-xl bg-[#16201b] border border-[#1e2923] text-white font-mono"
                  required
                />
              </div>

              <div>
                <label className="text-slate-300 font-bold block mb-1">UPI UTR / Reference ID *</label>
                <input
                  type="text"
                  value={settleRef}
                  onChange={(e) => setSettleRef(e.target.value)}
                  placeholder="e.g. 439201948291"
                  required
                  minLength={4}
                  className="w-full px-3 py-2 rounded-xl bg-[#16201b] border border-[#1e2923] text-white font-mono"
                />
              </div>

              {settleSuccessMsg && (
                <div className="p-3 rounded-xl bg-sport-500/10 border border-sport-500/40 text-sport-400 text-xs flex items-center space-x-2">
                  <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
                  <span>{settleSuccessMsg}</span>
                </div>
              )}

              <div className="flex justify-end space-x-2 pt-2">
                <button
                  type="button"
                  onClick={() => setSettleVenue(null)}
                  className="px-4 py-2 rounded-xl bg-[#16201b] text-slate-300 font-bold"
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={settling || settleAmount <= 0}
                  className="px-5 py-2 rounded-xl bg-sport-500 text-black font-extrabold shadow-glow-sm transition active:scale-95 disabled:opacity-40"
                >
                  {settling ? 'Updating...' : 'Confirm Paid (Clear Balance)'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

    </div>
  );
};

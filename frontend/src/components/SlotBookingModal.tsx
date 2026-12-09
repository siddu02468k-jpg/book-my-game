import React, { useState, useEffect } from 'react';
import { 
  X, 
  MapPin, 
  CheckCircle2, 
  User, 
  Phone, 
  Users, 
  AlertCircle, 
  Share2, 
  IndianRupee,
  Smartphone,
  ArrowRight,
  QrCode,
  Sunrise,
  Sun,
  Moon,
  Sparkles,
  ShieldCheck
} from 'lucide-react';
import { Venue, VenueResource, SlotAvailability, Booking } from '../types';
import { api } from '../services/api';
import { triggerHaptic } from '../utils/device';

interface SlotBookingModalProps {
  venue: Venue | null;
  onClose: () => void;
  onBookingSuccess: (booking: Booking) => void;
}

const getIstDateStr = (offsetDays: number = 0): string => {
  const istMs = Date.now() + 5.5 * 60 * 60 * 1000 + offsetDays * 86400 * 1000;
  return new Date(istMs).toISOString().split('T')[0];
};

export const SlotBookingModal: React.FC<SlotBookingModalProps> = ({
  venue,
  onClose,
  onBookingSuccess,
}) => {
  const [selectedDate, setSelectedDate] = useState<string>(() => getIstDateStr(0));
  const [selectedSport, setSelectedSport] = useState<string>('');
  const [resources, setResources] = useState<VenueResource[]>([]);
  const [selectedResourceId, setSelectedResourceId] = useState<string>('');
  const [duration, setDuration] = useState<number>(1);
  const [withLights, setWithLights] = useState<boolean>(false);
  const [selectedStartHour, setSelectedStartHour] = useState<number | null>(null);

  const [playerName, setPlayerName] = useState<string>('');
  const [playerPhone, setPlayerPhone] = useState<string>('');
  const [playersCount, setPlayersCount] = useState<number>(4);
  const [paymentChoice, setPaymentChoice] = useState<'pay_at_venue' | 'upi'>('pay_at_venue');

  const [slots, setSlots] = useState<SlotAvailability[]>([]);
  const [loadingSlots, setLoadingSlots] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  
  // Stages: 'booking' -> 'upi_payment' (if online pay selected) -> 'confirmed'
  const [currentStage, setCurrentStage] = useState<'booking' | 'upi_payment' | 'confirmed'>('booking');
  const [pendingBooking, setPendingBooking] = useState<Booking | null>(null);
  const [confirmedBooking, setConfirmedBooking] = useState<Booking | null>(null);
  const [utrInput, setUtrInput] = useState<string>('');
  const [razorpayConfigured, setRazorpayConfigured] = useState<boolean>(false);

  // Reset modal flow whenever a new venue opens
  useEffect(() => {
    if (venue) {
      setCurrentStage('booking');
      setPendingBooking(null);
      setConfirmedBooking(null);
      setUtrInput('');
      setError(null);
      setWithLights(false);
      setSelectedStartHour(null);
      const initialSport = venue.sports[0] || 'badminton';
      setSelectedSport(initialSport);

      const initialResources = Array.isArray(venue.resources) ? venue.resources : [];
      setResources(initialResources);
      const initialMatching = initialResources.filter(
        (r) => !r.sportSlug || r.sportSlug.toLowerCase() === initialSport.toLowerCase()
      );
      const firstActive =
        initialMatching.find((r) => r.isActive && r.status === 'active') || initialMatching[0];
      setSelectedResourceId(firstActive?.id || '');

      api
        .getVenueResources(venue.id)
        .then((fresh) => {
          if (Array.isArray(fresh)) {
            setResources(fresh);
          }
        })
        .catch(() => undefined);

      const user = api.getStoredUser();
      if (user) {
        setPlayerName(user.name);
        if (user.phone) setPlayerPhone(user.phone);
      }
      api.getPaymentConfig().then((cfg) => {
        setRazorpayConfigured(Boolean(cfg?.razorpayConfigured));
      });
    }
  }, [venue?.id]);

  // Filter resources strictly by selected sport and auto-select a valid active resource on sport change
  const normalizedSelectedSport = (selectedSport || venue?.sports?.[0] || '').toLowerCase();
  const filteredResources = resources.filter(
    (r) => !r.sportSlug || r.sportSlug.toLowerCase() === normalizedSelectedSport
  );

  useEffect(() => {
    if (!venue) return;
    const matching = resources.filter(
      (r) => !r.sportSlug || r.sportSlug.toLowerCase() === normalizedSelectedSport
    );
    if (matching.length === 0) {
      setSelectedResourceId('');
      setSelectedStartHour(null);
      setSlots([]);
      return;
    }
    setSelectedResourceId((prev) => {
      const current = matching.find((r) => r.id === prev);
      if (current && current.isActive && current.status === 'active') {
        return current.id;
      }
      const activeMatch = matching.find((r) => r.isActive && r.status === 'active');
      if (activeMatch) return activeMatch.id;
      return current ? current.id : matching[0].id;
    });
  }, [venue?.id, normalizedSelectedSport, resources]);

  useEffect(() => {
    if (!venue) return;
    if (filteredResources.length === 0) {
      setSlots([]);
      setSelectedStartHour(null);
      return;
    }
    const targetResId =
      selectedResourceId && filteredResources.some((r) => r.id === selectedResourceId)
        ? selectedResourceId
        : filteredResources[0]?.id;
    if (targetResId) {
      fetchSlots(venue.id, selectedDate, targetResId, withLights);
    }
  }, [venue?.id, selectedDate, selectedResourceId, normalizedSelectedSport, filteredResources.length, withLights]);

  if (!venue) return null;

  const selectedResource = filteredResources.find((r) => r.id === selectedResourceId) || filteredResources[0];
  const isSelectedResourceAvailable = Boolean(
    selectedResource && selectedResource.isActive && selectedResource.status === 'active'
  );

  const fetchSlots = async (venueId: string, date: string, resourceId?: string, lights: boolean = false) => {
    try {
      setLoadingSlots(true);
      setError(null);
      const data = await api.getVenueSlots(venueId, date, resourceId, lights);
      setSlots(data);
      setSelectedStartHour(null);
    } catch (err: any) {
      setError(err.message || 'Failed to fetch slots');
    } finally {
      setLoadingSlots(false);
    }
  };

  const handleDateChange = (date: string) => {
    triggerHaptic();
    setSelectedDate(date);
    setSelectedStartHour(null);
  };

  const handleSelectSlot = (hour: number) => {
    triggerHaptic();
    if (!isSelectedResourceAvailable) {
      setError(
        selectedResource?.status === 'maintenance'
          ? `${selectedResource.name} is currently under maintenance.`
          : `${selectedResource?.name || 'Selected resource'} is currently disabled.`
      );
      return;
    }
    const requiredHours = duration;
    for (let h = hour; h < hour + requiredHours; h++) {
      const s = slots.find((item) => item.hour === h);
      if (!s || s.isBooked || s.isPast || s.isMaintenance || s.isDisabled) {
        setError(`Cannot select ${requiredHours} hours starting at this slot (one or more slots are unavailable).`);
        return;
      }
    }
    setError(null);
    setSelectedStartHour(hour);
  };

  const handleStartBooking = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isSelectedResourceAvailable) {
      setError('Selected court / net is currently unavailable for booking.');
      return;
    }
    if (selectedStartHour === null) {
      setError('Please select an available start slot from the matrix below.');
      return;
    }
    if (!playerName.trim() || !playerPhone.trim()) {
      setError('Please provide your name and phone number for booking.');
      return;
    }

    try {
      setSubmitting(true);
      setError(null);
      const booking = await api.createBooking({
        venueId: venue.id,
        resourceId: selectedResourceId || undefined,
        sportSlug: selectedSport,
        date: selectedDate,
        startHour: selectedStartHour,
        hours: duration,
        playerName: playerName.trim(),
        playerPhone: playerPhone.trim(),
        playersCount,
        withLights,
        paymentMethod: paymentChoice,
      });

      triggerHaptic();

      if (paymentChoice === 'upi') {
        setPendingBooking(booking);
        setUtrInput('');
        setCurrentStage('upi_payment');
      } else {
        setConfirmedBooking(booking);
        setCurrentStage('confirmed');
        onBookingSuccess(booking);
      }
    } catch (err: any) {
      setError(err.message || 'Booking failed');
    } finally {
      setSubmitting(false);
    }
  };

  // Genuine Razorpay Checkout flow (active when backend RAZORPAY_KEY_ID & SECRET are configured)
  const handlePayViaRazorpay = async () => {
    if (!pendingBooking) return;
    try {
      setSubmitting(true);
      setError(null);
      const orderRes = await api.createPaymentOrder(pendingBooking.id, pendingBooking.guestAccessToken);
      if (orderRes?.mode !== 'razorpay' || !orderRes?.data?.orderId) {
        setError('Razorpay gateway is not active. Please use Direct UPI QR + UTR below.');
        return;
      }

      const ensureScript = () =>
        new Promise<boolean>((resolve) => {
          if ((window as any).Razorpay) return resolve(true);
          const s = document.createElement('script');
          s.src = 'https://checkout.razorpay.com/v1/checkout.js';
          s.onload = () => resolve(true);
          s.onerror = () => resolve(false);
          document.body.appendChild(s);
        });

      const loaded = await ensureScript();
      if (!loaded || !(window as any).Razorpay) {
        setError('Could not load Razorpay Checkout script. Please check internet connection or use Direct UPI UTR.');
        return;
      }

      const rzp = new (window as any).Razorpay({
        key: orderRes.data.razorpayKeyId,
        amount: orderRes.data.amountPaise,
        currency: orderRes.data.currency || 'INR',
        name: 'Book My Game — Kurnool',
        description: `${venue.name} (${pendingBooking.bookingRef})`,
        order_id: orderRes.data.orderId,
        handler: async (response: any) => {
          try {
            const verified = await api.verifyPayment(
              pendingBooking.id,
              {
                razorpay_order_id: response.razorpay_order_id,
                razorpay_payment_id: response.razorpay_payment_id,
                razorpay_signature: response.razorpay_signature,
              },
              pendingBooking.guestAccessToken
            );
            triggerHaptic();
            setConfirmedBooking(verified);
            setCurrentStage('confirmed');
            onBookingSuccess(verified);
          } catch (verifyErr: any) {
            setError(verifyErr.message || 'Razorpay signature verification failed.');
          }
        },
        theme: { color: '#10b981' },
      });
      rzp.open();
    } catch (err: any) {
      setError(err.message || 'Razorpay initialization failed');
    } finally {
      setSubmitting(false);
    }
  };

  // Called when user submits real 12-digit UPI UTR reference for owner confirmation
  const handleCompleteUpiPayment = async () => {
    if (!pendingBooking) return;
    const cleanUtr = utrInput.trim().toUpperCase();
    if (!/^[A-Z0-9]{8,30}$/.test(cleanUtr)) {
      setError('Please enter your genuine UPI UTR / Transaction Reference ID (8–30 alphanumeric characters) from your UPI app.');
      return;
    }

    try {
      setSubmitting(true);
      setError(null);
      const res = await api.submitDirectUpiUtr(pendingBooking.id, cleanUtr, pendingBooking.guestAccessToken);
      triggerHaptic();
      setConfirmedBooking(res.data);
      setCurrentStage('confirmed');
      onBookingSuccess(res.data);
    } catch (err: any) {
      setError(err.message || 'Could not submit UPI transaction reference');
    } finally {
      setSubmitting(false);
    }
  };

  const handleShareWhatsApp = () => {
    if (!confirmedBooking) return;
    triggerHaptic();
    const msg = 
`⚡ *BOOK MY GAME PASS* ⚡
━━━━━━━━━━━━━━━━━━
🎫 *Ref ID:* ${confirmedBooking.bookingRef}
🏟️ *Venue:* ${confirmedBooking.venueName}${confirmedBooking.resourceName ? `\n🏏 *Court / Resource:* ${confirmedBooking.resourceName}` : ''}
📍 *Area:* ${confirmedBooking.venueArea}, Kurnool
🏅 *Sport:* ${confirmedBooking.sportName}
💡 *Lighting:* ${confirmedBooking.withLights ? 'With Floodlights' : 'Without Lights'}
📅 *Date:* ${confirmedBooking.date}
⏰ *Slot:* ${confirmedBooking.startHour}:00 - ${confirmedBooking.endHour}:00 (${confirmedBooking.hours} hr)
💰 *Amount:* ₹${confirmedBooking.amount} (${confirmedBooking.paymentStatus === 'paid' ? 'PAID ONLINE' : 'PAY AT VENUE'})
👤 *Player:* ${confirmedBooking.playerName} (${confirmedBooking.playerPhone})
━━━━━━━━━━━━━━━━━━
📍 *Location:* https://maps.google.com/?q=${encodeURIComponent(confirmedBooking.venueName + ' ' + confirmedBooking.venueArea + ' Kurnool')}
_Show this message to the venue operator upon arrival._`;

    const url = `https://api.whatsapp.com/send?text=${encodeURIComponent(msg)}`;
    window.open(url, '_blank');
  };

  const todayStr = getIstDateStr(0);
  const tomorrowStr = getIstDateStr(1);

  const checkDate = new Date(`${selectedDate}T12:00:00Z`);
  const dayOfWeek = checkDate.getUTCDay();
  const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;

  const resolveTierRate = (res?: VenueResource, lights: boolean = withLights): number => {
    const weekdayNoLights = res ? res.pricePerHour : venue.pricePerHour;
    const weekendNoLights = res?.weekendPricePerHour ?? venue.weekendPricePerHour ?? weekdayNoLights;
    const weekdayWithLights = res?.withLightsPricePerHour ?? venue.withLightsPricePerHour ?? weekdayNoLights;
    const weekendWithLights =
      res?.weekendWithLightsPricePerHour ??
      (res?.withLightsPricePerHour !== undefined ? res.withLightsPricePerHour : venue.weekendWithLightsPricePerHour) ??
      venue.withLightsPricePerHour ??
      weekendNoLights;
    if (lights && isWeekend) return weekendWithLights;
    if (lights) return weekdayWithLights;
    return isWeekend ? weekendNoLights : weekdayNoLights;
  };

  const withoutLightsRate = resolveTierRate(selectedResource, false);
  const withLightsRate = resolveTierRate(selectedResource, true);
  const currentHourlyRate = withLights ? withLightsRate : withoutLightsRate;
  const baseSlotAmount = currentHourlyRate * duration; // Turf Owner's full base price (e.g. ₹1,000)
  const platformFee = Math.round(baseSlotAmount * (venue.commissionRate || 0.05)); // 5% Platform Fee added on top (e.g. ₹50)
  const totalAmount = baseSlotAmount + platformFee; // Total customer pays (e.g. ₹1,050)

  // NPCI standard UPI Payment Payload directly to Venue Owner
  const upiId = venue.ownerUpiId || 'bookmygame@upi';
  const bookingRefForUpi = pendingBooking?.bookingRef || 'BMG';
  const upiPayPayload = `upi://pay?pa=${encodeURIComponent(upiId)}&pn=${encodeURIComponent(venue.name)}&am=${totalAmount}.00&cu=INR&tn=${encodeURIComponent('Slot Booking ' + bookingRefForUpi)}`;
  const upiPaymentQrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=220x220&data=${encodeURIComponent(upiPayPayload)}`;

  // Scannable Entry Pass QR for Venue Operator Check-in
  const entryPassPayload = confirmedBooking ? confirmedBooking.bookingRef : '';
  const entryPassQrUrl = confirmedBooking
    ? `https://api.qrserver.com/v1/create-qr-code/?size=180x180&data=${encodeURIComponent(entryPassPayload)}&color=22c55e&bgcolor=0f1512`
    : '';

  // Segregate slots into daylight / evening segments
  const morningSlots = slots.filter((s) => s.hour >= 6 && s.hour < 12);
  const afternoonSlots = slots.filter((s) => s.hour >= 12 && s.hour < 17);
  const eveningSlots = slots.filter((s) => s.hour >= 17 && s.hour <= 23);

  const renderSlotGrid = (sectionSlots: SlotAvailability[]) => (
    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2">
      {sectionSlots.map((slot) => {
        const isSelected = selectedStartHour === slot.hour;
        const isDisabled = slot.isBooked || slot.isPast || Boolean(slot.isMaintenance) || Boolean(slot.isDisabled);

        return (
          <button
            key={slot.hour}
            type="button"
            disabled={isDisabled}
            onClick={() => handleSelectSlot(slot.hour)}
            className={`p-2.5 rounded-2xl border text-left transition-all relative overflow-hidden active:scale-95 ${
              isSelected
                ? 'bg-sport-500 text-black border-sport-400 shadow-glow font-black ring-2 ring-sport-400'
                : slot.isMaintenance
                ? 'bg-amber-950/30 text-amber-400/70 border-amber-800/50 cursor-not-allowed'
                : isDisabled
                ? 'bg-[#101713]/40 text-slate-600 border-slate-800/60 cursor-not-allowed line-through'
                : 'bg-[#16201b] hover:bg-[#1f2d26] text-slate-200 border-[#1e2923] hover:border-sport-500/50 hover:shadow-glow-sm'
            }`}
          >
            <div className="flex items-center justify-between">
              <span className={`text-xs font-bold ${isSelected ? 'text-black' : 'text-white'}`}>
                {slot.timeString}
              </span>
              {isSelected && (
                <span className="w-2 h-2 rounded-full bg-black animate-ping" />
              )}
            </div>
            <div className={`text-[10px] mt-1 font-semibold flex items-center justify-between ${
              isSelected ? 'text-black/80 font-bold' : slot.isMaintenance ? 'text-amber-400' : isDisabled ? 'text-slate-600' : 'text-sport-400'
            }`}>
              <span>
                {slot.isMaintenance
                  ? 'Maintenance'
                  : slot.isDisabled
                  ? 'Disabled'
                  : slot.isBooked
                  ? 'Booked'
                  : slot.isPast
                  ? 'Passed'
                  : `₹${slot.price}`}
              </span>
              {!isDisabled && !isSelected && (
                <span className="text-[9px] text-slate-500 font-normal">Available</span>
              )}
            </div>
          </button>
        );
      })}
    </div>
  );

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/80 backdrop-blur-md animate-in fade-in duration-200">
      <div className="bg-[#0f1512] border border-[#1e2923] w-full max-w-2xl rounded-t-3xl sm:rounded-3xl max-h-[92vh] flex flex-col overflow-hidden shadow-2xl safe-padding-bottom">
        
        {/* Modal Header */}
        <div className="px-5 py-4 border-b border-[#1e2923] flex items-center justify-between bg-[#0a0f0d]/90">
          <div>
            <div className="flex items-center space-x-2">
              <h2 className="text-base sm:text-lg font-black text-white uppercase tracking-tight">
                {venue.name}
              </h2>
              <span className="inline-flex items-center space-x-1 px-2 py-0.5 rounded-full bg-sport-500/10 border border-sport-500/20 text-sport-400 text-[10px] font-bold">
                <ShieldCheck className="w-3 h-3" />
                <span>Verified Turf</span>
              </span>
            </div>
            <div className="flex items-center space-x-1 text-slate-400 text-xs mt-0.5">
              <MapPin className="w-3 h-3 text-sport-400" />
              <span>{venue.area}, Kurnool</span>
            </div>
          </div>
          <button
            onClick={() => {
              triggerHaptic();
              onClose();
            }}
            className="p-1.5 rounded-xl bg-[#16201b] text-slate-400 hover:text-white border border-[#1e2923] transition active:scale-95"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5 no-scrollbar">
          
          {/* STAGE 2: DIRECT UPI PAYMENT QR & HONEST UTR VERIFICATION */}
          {currentStage === 'upi_payment' && pendingBooking && (
            <div className="py-4 text-center space-y-4">
              <span className="text-[10px] font-extrabold tracking-wider uppercase px-3 py-1 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30">
                10-Min Slot Hold • Direct UPI to Owner
              </span>
              <h3 className="text-xl font-black text-white">
                Pay ₹{totalAmount} to {venue.name}
              </h3>
              <p className="text-xs text-slate-300 max-w-xs mx-auto leading-relaxed">
                Scan with PhonePe, Google Pay, or Paytm, then enter your real UPI UTR / Transaction ID below so the turf owner can confirm your payment.
              </p>
              {error && (
                <div className="p-2.5 rounded-xl bg-rose-950/60 border border-rose-800 text-rose-300 text-xs max-w-xs mx-auto">
                  {error}
                </div>
              )}
              <div className="flex items-center justify-center space-x-2 text-xs text-slate-400 bg-[#16201b] py-2 px-3 rounded-xl max-w-xs mx-auto border border-[#1e2923]">
                <span>Court: <strong className="text-white">₹{baseSlotAmount}</strong></span>
                <span>•</span>
                <span>Fee (5%): <strong className="text-sport-400">₹{platformFee}</strong></span>
              </div>

              {/* Real UPI QR Box */}
              <div className="bg-white p-4 rounded-3xl max-w-[240px] mx-auto shadow-glow flex flex-col items-center justify-center border-4 border-sport-500/30">
                <img 
                  src={upiPaymentQrUrl} 
                  alt="UPI Payment QR" 
                  className="w-48 h-48 rounded-xl object-contain"
                />
                <span className="text-[11px] font-bold text-black mt-2 font-mono">
                  UPI ID: {upiId}
                </span>
                <span className="text-[9px] text-slate-500 mt-0.5">
                  Verified NPCI Direct Transfer
                </span>
              </div>

              {/* Direct UPI Intent Link & Real UTR Input */}
              <div className="pt-2 max-w-xs mx-auto space-y-3">
                {razorpayConfigured && (
                  <button
                    type="button"
                    onClick={handlePayViaRazorpay}
                    disabled={submitting}
                    className="w-full py-3 rounded-2xl bg-emerald-500 hover:bg-emerald-400 text-black font-black text-xs shadow-glow flex items-center justify-center space-x-2 transition active:scale-95"
                  >
                    <ShieldCheck className="w-4 h-4" />
                    <span>Pay Securely via Razorpay</span>
                  </button>
                )}

                <a
                  href={upiPayPayload}
                  className="w-full py-3 rounded-2xl bg-sport-500 hover:bg-sport-400 text-black font-black text-xs shadow-glow flex items-center justify-center space-x-2 transition active:scale-95"
                >
                  <Smartphone className="w-4 h-4" />
                  <span>Open UPI App on Phone</span>
                </a>

                <div className="text-left space-y-1.5">
                  <label className="text-[10px] font-bold uppercase text-slate-400 block">
                    Enter 12-Digit UPI UTR / Transaction ID *
                  </label>
                  <input
                    type="text"
                    value={utrInput}
                    onChange={(e) => setUtrInput(e.target.value)}
                    placeholder="e.g. 431987654321"
                    className="w-full px-3 py-2 rounded-xl bg-[#0a0f0d] border border-[#1e2923] text-xs font-mono text-white placeholder-slate-500 focus:outline-none focus:border-sport-500"
                  />
                </div>

                <button
                  type="button"
                  onClick={handleCompleteUpiPayment}
                  disabled={submitting || !utrInput.trim()}
                  className="w-full py-2.5 rounded-2xl bg-[#16201b] hover:bg-[#1f2c25] text-sport-400 border border-sport-500/40 font-bold text-xs flex items-center justify-center space-x-1.5 transition active:scale-95 disabled:opacity-40"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>{submitting ? 'Submitting UTR...' : 'Submit UTR & Get Match Pass'}</span>
                </button>
              </div>
            </div>
          )}

          {/* STAGE 3: MATCH ENTRY PASS TICKET */}
          {currentStage === 'confirmed' && confirmedBooking && (
            <div className="py-4 text-center space-y-4">
              <div className="w-14 h-14 rounded-2xl bg-sport-500/20 text-sport-400 border border-sport-500/40 flex items-center justify-center mx-auto shadow-glow">
                <CheckCircle2 className="w-8 h-8" />
              </div>
              <div>
                <span className="text-[10px] font-extrabold tracking-wider uppercase px-3 py-1 rounded-full bg-sport-500/10 text-sport-400 border border-sport-500/30">
                  {confirmedBooking.paymentStatus === 'paid'
                    ? 'Paid & Confirmed'
                    : confirmedBooking.paymentStatus === 'pending_verification'
                    ? 'Slot Confirmed (Owner Checking UTR)'
                    : 'Slot Confirmed (Pay at Venue)'}
                </span>
                <h3 className="text-2xl font-black text-white mt-2">
                  Pass Ref: {confirmedBooking.bookingRef}
                </h3>
                <p className="text-xs text-slate-400 mt-1">
                  Show this match entry pass to the turf operator when you arrive.
                </p>
              </div>

              {/* Scannable Match Entry Pass Card */}
              <div className="bg-[#16201b] border border-sport-500/40 rounded-3xl p-5 text-left max-w-sm mx-auto shadow-glow relative overflow-hidden">
                <div className="flex items-center justify-between pb-3 border-b border-[#1e2923]">
                  <div>
                    <span className="text-[9px] text-sport-400 font-black uppercase tracking-widest block">MATCH ENTRY PASS</span>
                    <h4 className="text-sm font-black text-white">{confirmedBooking.venueName}</h4>
                  </div>
                  <div className="text-right">
                    <span className="font-mono text-xs font-bold text-white bg-[#0a0f0d] px-2.5 py-1 rounded-lg border border-[#1e2923]">
                      {confirmedBooking.bookingRef}
                    </span>
                  </div>
                </div>

                {/* Entry Pass QR Code */}
                <div className="py-4 flex flex-col items-center justify-center">
                  <div className="p-3 rounded-2xl bg-[#0f1512] border border-sport-500/30 shadow-inner">
                    <img 
                      src={entryPassQrUrl} 
                      alt={`Pass ${confirmedBooking.bookingRef}`} 
                      className="w-36 h-36 rounded-xl object-contain" 
                    />
                  </div>
                  <span className="text-[10px] text-slate-400 mt-2 flex items-center space-x-1">
                    <QrCode className="w-3.5 h-3.5 text-sport-400" />
                    <span>Scan at turf counter for instant check-in</span>
                  </span>
                </div>

                <div className="space-y-1.5 pt-2 border-t border-[#1e2923] text-xs">
                  {confirmedBooking.resourceName && (
                    <div className="flex justify-between">
                      <span className="text-slate-400">Court / Resource</span>
                      <span className="text-sport-300 font-black">{confirmedBooking.resourceName}</span>
                    </div>
                  )}
                  <div className="flex justify-between">
                    <span className="text-slate-400">Date & Slot</span>
                    <span className="text-white font-bold">{confirmedBooking.date} • {confirmedBooking.startHour}:00 - {confirmedBooking.endHour}:00</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Sport</span>
                    <span className="text-sport-400 font-bold capitalize">{confirmedBooking.sportName}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Lighting</span>
                    <span className="text-amber-300 font-bold">
                      {confirmedBooking.withLights ? 'With Floodlights' : 'Without Lights'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Total Price</span>
                    <span className="text-white font-black">
                      ₹{confirmedBooking.amount}{' '}
                      {confirmedBooking.paymentStatus === 'paid'
                        ? '● PAID ONLINE'
                        : confirmedBooking.paymentStatus === 'pending_verification'
                        ? '(UTR Submitted)'
                        : '(Pay at Venue)'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Player</span>
                    <span className="text-slate-300 font-medium">{confirmedBooking.playerName} ({confirmedBooking.playerPhone})</span>
                  </div>
                </div>
              </div>

              {/* WhatsApp Share Button */}
              <div className="pt-2 flex flex-col sm:flex-row items-center justify-center gap-2 max-w-sm mx-auto">
                <button
                  type="button"
                  onClick={handleShareWhatsApp}
                  className="w-full py-3 rounded-2xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow-md flex items-center justify-center space-x-2 transition active:scale-95"
                >
                  <Share2 className="w-4 h-4" />
                  <span>Send Ticket to WhatsApp</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    triggerHaptic();
                    onClose();
                  }}
                  className="w-full sm:w-auto px-6 py-3 rounded-2xl bg-[#16201b] hover:bg-[#1e2923] text-slate-200 border border-[#1e2923] font-bold text-xs"
                >
                  Done
                </button>
              </div>

            </div>
          )}

          {/* STAGE 1: BOOKING FORM */}
          {currentStage === 'booking' && (
            <form onSubmit={handleStartBooking} className="space-y-5">
              
              {/* Error banner */}
              {error && (
                <div className="p-3 rounded-2xl bg-rose-950/60 border border-rose-800 text-rose-300 text-xs flex items-center space-x-2">
                  <AlertCircle className="w-4 h-4 flex-shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              {/* 1. Pick Sport */}
              {venue.sports.length > 1 && (
                <div>
                  <label className="block text-xs font-black text-slate-300 uppercase tracking-wider mb-2">
                    1. Select Sport
                  </label>
                  <div className="flex flex-wrap gap-2">
                    {venue.sports.map((sp) => (
                      <button
                        type="button"
                        key={sp}
                        onClick={() => {
                          triggerHaptic();
                          setError(null);
                          setSelectedStartHour(null);
                          setSelectedSport(sp);
                        }}
                        className={`px-3.5 py-1.5 rounded-xl text-xs font-bold capitalize border transition-all active:scale-95 ${
                          selectedSport === sp
                            ? 'bg-sport-500 text-black border-sport-400 shadow-glow-sm'
                            : 'bg-[#16201b] text-slate-300 border-[#1e2923] hover:border-slate-600'
                        }`}
                      >
                        {sp}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Select Court / Net / Turf Resource (filtered by Selected Sport) */}
              <div>
                <label className="block text-xs font-black text-slate-300 uppercase tracking-wider mb-2">
                  Select Court / Net / Turf ({selectedSport})
                </label>
                {filteredResources.length === 0 ? (
                  <div className="p-3 rounded-2xl bg-amber-950/40 border border-amber-800/60 text-amber-300 text-xs flex items-center space-x-2">
                    <AlertCircle className="w-4 h-4 flex-shrink-0" />
                    <span>
                      No courts, nets, or turfs are configured for <strong className="capitalize">{selectedSport}</strong> at this venue yet. Please choose another sport.
                    </span>
                  </div>
                ) : (
                  <>
                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2">
                      {filteredResources.map((resItem) => {
                        const isResSelected = (selectedResource?.id || '') === resItem.id;
                        const isMaintenance = resItem.status === 'maintenance';
                        const isDisabledRes = resItem.status === 'disabled' || (!resItem.isActive && !isMaintenance);
                        const isUnavailable = isMaintenance || isDisabledRes;
                        const displayRate = resolveTierRate(resItem, withLights);

                        return (
                          <button
                            key={resItem.id}
                            type="button"
                            onClick={() => {
                              triggerHaptic();
                              setError(null);
                              setSelectedResourceId(resItem.id);
                              setSelectedStartHour(null);
                            }}
                            className={`p-3 rounded-2xl border text-left transition-all active:scale-95 ${
                              isResSelected
                                ? isUnavailable
                                  ? 'bg-amber-950/30 border-amber-500 text-white'
                                  : 'bg-sport-500 text-black border-sport-400 shadow-glow-sm'
                                : isUnavailable
                                ? 'bg-[#101713] border-slate-800 text-slate-500 hover:border-slate-700'
                                : 'bg-[#16201b] border-[#1e2923] text-slate-200 hover:border-sport-500/50'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-1">
                              <span className={`text-xs font-black truncate ${isResSelected && !isUnavailable ? 'text-black' : 'text-white'}`}>
                                {resItem.name}
                              </span>
                              <span
                                className={`text-[9px] font-bold px-1.5 py-0.5 rounded uppercase flex-shrink-0 ${
                                  isMaintenance
                                    ? 'bg-amber-500/20 text-amber-300'
                                    : isDisabledRes
                                    ? 'bg-slate-800 text-slate-400'
                                    : isResSelected
                                    ? 'bg-black/15 text-black'
                                    : 'bg-sport-500/15 text-sport-400'
                                }`}
                              >
                                {isMaintenance ? 'Maint.' : isDisabledRes ? 'Disabled' : 'Open'}
                              </span>
                            </div>
                            <div className={`text-[10px] mt-1 font-bold ${isResSelected && !isUnavailable ? 'text-black/80' : 'text-sport-400'}`}>
                              ₹{displayRate}/hr
                            </div>
                          </button>
                        );
                      })}
                    </div>
                    {!isSelectedResourceAvailable && selectedResource && (
                      <div className="mt-2 p-2.5 rounded-xl bg-amber-950/40 border border-amber-800/60 text-amber-300 text-xs flex items-center space-x-2">
                        <AlertCircle className="w-4 h-4 flex-shrink-0" />
                        <span>
                          <strong>{selectedResource.name}</strong> is currently{' '}
                          {selectedResource.status === 'maintenance'
                            ? `under maintenance${selectedResource.maintenanceReason ? ` (${selectedResource.maintenanceReason})` : ''}`
                            : 'disabled by the owner'}
                          . Please select another available court/net.
                        </span>
                      </div>
                    )}
                  </>
                )}
              </div>

              {/* 2. Pick Date & Duration */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-black text-slate-300 uppercase tracking-wider mb-2">
                    2. Select Date
                  </label>
                  <div className="flex space-x-2">
                    <button
                      type="button"
                      onClick={() => handleDateChange(todayStr)}
                      className={`flex-1 py-2 rounded-xl text-xs font-bold border transition active:scale-95 ${
                        selectedDate === todayStr
                          ? 'bg-sport-500 text-black border-sport-400 shadow-glow-sm'
                          : 'bg-[#16201b] text-slate-300 border-[#1e2923]'
                      }`}
                    >
                      Today
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDateChange(tomorrowStr)}
                      className={`flex-1 py-2 rounded-xl text-xs font-bold border transition active:scale-95 ${
                        selectedDate === tomorrowStr
                          ? 'bg-sport-500 text-black border-sport-400 shadow-glow-sm'
                          : 'bg-[#16201b] text-slate-300 border-[#1e2923]'
                      }`}
                    >
                      Tomorrow
                    </button>
                    <input
                      type="date"
                      value={selectedDate}
                      min={todayStr}
                      onChange={(e) => handleDateChange(e.target.value)}
                      className="px-2.5 py-1.5 rounded-xl bg-[#16201b] border border-[#1e2923] text-xs text-white focus:outline-none focus:border-sport-500"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-black text-slate-300 uppercase tracking-wider mb-2">
                    Match Duration
                  </label>
                  <div className="flex space-x-2">
                    {[1, 2, 3].map((hrs) => (
                      <button
                        type="button"
                        key={hrs}
                        onClick={() => {
                          triggerHaptic();
                          setDuration(hrs);
                          setSelectedStartHour(null);
                        }}
                        className={`flex-1 py-2 rounded-xl text-xs font-bold border transition active:scale-95 ${
                          duration === hrs
                            ? 'bg-sport-500 text-black border-sport-400 shadow-glow-sm'
                            : 'bg-[#16201b] text-slate-300 border-[#1e2923]'
                        }`}
                      >
                        {hrs} {hrs === 1 ? 'Hour' : 'Hours'}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Floodlights / Lighting Pricing Tier */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <label className="text-xs font-black text-slate-300 uppercase tracking-wider">
                    Turf Lighting ({isWeekend ? 'Weekend Rate' : 'Weekday Rate'})
                  </label>
                  <span className="text-[10px] text-slate-400">
                    {isWeekend ? 'Sat / Sun pricing applied' : 'Mon–Fri pricing applied'}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      triggerHaptic();
                      setWithLights(false);
                    }}
                    className={`p-3 rounded-2xl border text-left transition-all active:scale-95 ${
                      !withLights
                        ? 'bg-sport-500/15 border-sport-500 text-white shadow-glow-sm ring-1 ring-sport-500'
                        : 'bg-[#16201b] border-[#1e2923] text-slate-300 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-black flex items-center space-x-1.5">
                        <Sun className="w-3.5 h-3.5 text-sport-400" />
                        <span>Without Lights</span>
                      </span>
                      <span className="text-xs font-black text-sport-400">₹{withoutLightsRate}/hr</span>
                    </div>
                    <span className="text-[10px] text-slate-400 block mt-0.5">
                      {isWeekend ? 'Weekend daytime / no lights' : 'Weekday daytime / no lights'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      triggerHaptic();
                      setWithLights(true);
                    }}
                    className={`p-3 rounded-2xl border text-left transition-all active:scale-95 ${
                      withLights
                        ? 'bg-amber-500/15 border-amber-400 text-white shadow-glow-sm ring-1 ring-amber-400'
                        : 'bg-[#16201b] border-[#1e2923] text-slate-300 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-black flex items-center space-x-1.5">
                        <Moon className="w-3.5 h-3.5 text-amber-400" />
                        <span>With Lights</span>
                      </span>
                      <span className="text-xs font-black text-amber-300">₹{withLightsRate}/hr</span>
                    </div>
                    <span className="text-[10px] text-slate-400 block mt-0.5">
                      {isWeekend ? 'Weekend floodlights rate' : 'Weekday floodlights rate'}
                    </span>
                  </button>
                </div>
              </div>

              {/* 3. Segmented Time-of-Day Slots */}
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-black text-slate-300 uppercase tracking-wider flex items-center space-x-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-sport-400" />
                    <span>3. Choose Your Slot</span>
                  </label>
                  <div className="flex items-center space-x-3 text-[10px] text-slate-400">
                    <span className="flex items-center space-x-1">
                      <span className="w-2.5 h-2.5 rounded-sm bg-sport-500/20 border border-sport-500"></span>
                      <span>Available</span>
                    </span>
                    <span className="flex items-center space-x-1">
                      <span className="w-2.5 h-2.5 rounded-sm bg-slate-800 border border-slate-700"></span>
                      <span>Booked</span>
                    </span>
                  </div>
                </div>

                {loadingSlots ? (
                  <div className="py-12 text-center text-xs text-slate-400 bg-[#16201b]/50 rounded-2xl border border-[#1e2923]">
                    Checking live slot availability...
                  </div>
                ) : slots.length === 0 ? (
                  <div className="py-8 text-center text-xs text-slate-400 bg-[#16201b]/50 rounded-2xl border border-[#1e2923]">
                    No slot data configured for this date.
                  </div>
                ) : (
                  <div className="space-y-4">
                    {/* Segment 1: Morning */}
                    {morningSlots.length > 0 && (
                      <div className="space-y-2">
                        <div className="flex items-center space-x-1.5 text-xs font-bold text-amber-400">
                          <Sunrise className="w-4 h-4" />
                          <span>Morning Slots (06:00 - 12:00)</span>
                          <span className="text-[10px] text-slate-500 font-normal ml-auto">
                            {morningSlots.filter(s => !s.isBooked && !s.isPast).length} open
                          </span>
                        </div>
                        {renderSlotGrid(morningSlots)}
                      </div>
                    )}

                    {/* Segment 2: Afternoon */}
                    {afternoonSlots.length > 0 && (
                      <div className="space-y-2">
                        <div className="flex items-center space-x-1.5 text-xs font-bold text-orange-400">
                          <Sun className="w-4 h-4" />
                          <span>Afternoon Slots (12:00 - 17:00)</span>
                          <span className="text-[10px] text-slate-500 font-normal ml-auto">
                            {afternoonSlots.filter(s => !s.isBooked && !s.isPast).length} open
                          </span>
                        </div>
                        {renderSlotGrid(afternoonSlots)}
                      </div>
                    )}

                    {/* Segment 3: Floodlit Evening */}
                    {eveningSlots.length > 0 && (
                      <div className="space-y-2">
                        <div className="flex items-center space-x-1.5 text-xs font-bold text-emerald-400">
                          <Moon className="w-4 h-4" />
                          <span>Floodlit Evening (17:00 - 23:00)</span>
                          <span className="text-[10px] px-2 py-0.2 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 font-semibold">
                            Peak Hours
                          </span>
                          <span className="text-[10px] text-slate-500 font-normal ml-auto">
                            {eveningSlots.filter(s => !s.isBooked && !s.isPast).length} open
                          </span>
                        </div>
                        {renderSlotGrid(eveningSlots)}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* 4. Player Details Form */}
              <div className="pt-2 border-t border-[#1e2923]">
                <label className="block text-xs font-black text-slate-300 uppercase tracking-wider mb-2">
                  4. Player Details
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="text-[10px] text-slate-400 mb-1 block">Full Name</label>
                    <div className="relative">
                      <User className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-2.5" />
                      <input
                        type="text"
                        value={playerName}
                        onChange={(e) => setPlayerName(e.target.value)}
                        placeholder="e.g. Ramesh Reddy"
                        className="w-full pl-8 pr-3 py-2 rounded-xl bg-[#16201b] border border-[#1e2923] text-xs text-white focus:outline-none focus:border-sport-500"
                        required
                      />
                    </div>
                  </div>

                  <div>
                    <label className="text-[10px] text-slate-400 mb-1 block">Mobile Number</label>
                    <div className="relative">
                      <Phone className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-2.5" />
                      <input
                        type="tel"
                        value={playerPhone}
                        onChange={(e) => setPlayerPhone(e.target.value)}
                        placeholder="e.g. 9876543210"
                        className="w-full pl-8 pr-3 py-2 rounded-xl bg-[#16201b] border border-[#1e2923] text-xs text-white focus:outline-none focus:border-sport-500"
                        required
                      />
                    </div>
                  </div>

                  <div>
                    <label className="text-[10px] text-slate-400 mb-1 block">Players Count</label>
                    <div className="relative">
                      <Users className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-2.5" />
                      <input
                        type="number"
                        min="1"
                        max="30"
                        value={playersCount}
                        onChange={(e) => setPlayersCount(Number(e.target.value))}
                        className="w-full pl-8 pr-3 py-2 rounded-xl bg-[#16201b] border border-[#1e2923] text-xs text-white focus:outline-none focus:border-sport-500"
                      />
                    </div>
                  </div>
                </div>
              </div>

              {/* 5. Payment Method Selector */}
              <div className="pt-2 border-t border-[#1e2923]">
                <label className="block text-xs font-black text-slate-300 uppercase tracking-wider mb-2">
                  5. Payment Preference
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      triggerHaptic();
                      setPaymentChoice('pay_at_venue');
                    }}
                    className={`p-3 rounded-2xl border text-left flex items-start space-x-3 transition active:scale-95 ${
                      paymentChoice === 'pay_at_venue'
                        ? 'bg-sport-500/10 border-sport-500 text-white shadow-glow-sm ring-1 ring-sport-500'
                        : 'bg-[#16201b] border-[#1e2923] text-slate-400 hover:border-slate-700'
                    }`}
                  >
                    <IndianRupee className="w-5 h-5 text-sport-400 flex-shrink-0 mt-0.5" />
                    <div>
                      <span className="font-bold text-xs text-white block">Pay at Venue</span>
                      <span className="text-[10px] text-slate-400">Pay cash or UPI upon arrival at the turf</span>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      triggerHaptic();
                      setPaymentChoice('upi');
                    }}
                    className={`p-3 rounded-2xl border text-left flex items-start space-x-3 transition active:scale-95 ${
                      paymentChoice === 'upi'
                        ? 'bg-sport-500/10 border-sport-500 text-white shadow-glow-sm ring-1 ring-sport-500'
                        : 'bg-[#16201b] border-[#1e2923] text-slate-400 hover:border-slate-700'
                    }`}
                  >
                    <Smartphone className="w-5 h-5 text-sport-400 flex-shrink-0 mt-0.5" />
                    <div>
                      <span className="font-bold text-xs text-white block">UPI / Online Pay</span>
                      <span className="text-[10px] text-slate-400">PhonePe, Google Pay, Paytm &amp; QR code</span>
                    </div>
                  </button>
                </div>
              </div>

              {/* Sticky Checkout Summary & Submit Bar */}
              <div className="sticky bottom-0 bg-[#111815]/95 backdrop-blur-xl border border-[#1e2923] p-4 rounded-3xl space-y-3 shadow-2xl -mx-1 sm:mx-0">
                <div className="space-y-1 text-xs text-slate-300">
                  {selectedResource && (
                    <div className="flex justify-between items-center">
                      <span className="text-slate-400">Selected Resource</span>
                      <span className="text-sport-300 font-bold">{selectedResource.name}</span>
                    </div>
                  )}
                  <div className="flex justify-between items-center">
                    <span className="text-slate-400">
                      Court Slot Rate ({duration} hr • {isWeekend ? 'Weekend' : 'Weekday'} • {withLights ? 'With Lights' : 'No Lights'})
                    </span>
                    <span className="text-white font-medium">₹{baseSlotAmount}</span>
                  </div>
                  <div className="flex justify-between items-center">
                    <span className="text-slate-400">Platform Convenience Fee (5%)</span>
                    <span className="text-sport-400 font-medium">+₹{platformFee}</span>
                  </div>
                </div>

                <div className="pt-2 border-t border-[#1e2923] flex flex-col sm:flex-row items-center justify-between gap-3">
                  <div>
                    <span className="text-[10px] text-slate-400 uppercase tracking-wider block font-bold">Total Payable</span>
                    <div className="flex items-baseline space-x-2">
                      <span className="text-2xl font-black text-white">₹{totalAmount}</span>
                      <span className="text-xs text-sport-400 font-bold">
                        {paymentChoice === 'upi' ? '(Online UPI)' : '(Pay at venue)'}
                      </span>
                    </div>
                    {selectedStartHour !== null ? (
                      <span className="text-[11px] text-slate-300 block font-medium">
                        Slot: {selectedStartHour}:00 - {selectedStartHour + duration}:00 ({duration} hr)
                      </span>
                    ) : (
                      <span className="text-[10px] text-amber-400 block font-medium">
                        Select a slot above to proceed
                      </span>
                    )}
                  </div>

                  <button
                    type="submit"
                    disabled={submitting || selectedStartHour === null || !selectedResource || !isSelectedResourceAvailable}
                    className="w-full sm:w-auto px-7 py-3.5 rounded-2xl bg-sport-500 hover:bg-sport-400 text-black font-black text-sm transition shadow-glow active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center space-x-2"
                  >
                    <span>
                      {submitting ? 'Confirming...' : paymentChoice === 'upi' ? `Pay ₹${totalAmount} via UPI` : 'Confirm Slot Booking'}
                    </span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </div>
              </div>

            </form>
          )}

        </div>
      </div>
    </div>
  );
};

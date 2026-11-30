'use client';

import React, { useState, useEffect } from 'react';
import {
  Truck,
  CheckCircle2,
  AlertTriangle,
  X,
  FileDown,
  ShieldCheck,
  Zap,
  Save,
  RotateCw,
  Coins,
  ChevronDown,
  Upload,
  FileCode,
  Trash2,
  Building,
  RefreshCw,
  AlertCircle,
  Ban,
  Edit3,
} from 'lucide-react';
import { sanitizeVehicleNumber } from '@/lib/ewayBillService';

interface EWayBillGeneratorModalProps {
  isOpen: boolean;
  onClose: () => void;
  billData?: any;
  onSuccess?: (ewayBillNo: string) => void;
  initialTab?: 'form' | 'json_upload' | 'manage_ewb' | 'profiles';
}

export default function EWayBillGeneratorModal({
  isOpen,
  onClose,
  billData,
  onSuccess,
  initialTab = 'form',
}: EWayBillGeneratorModalProps) {
  // Navigation Tabs: 'form' | 'json_upload' | 'manage_ewb' | 'profiles'
  const [activeTab, setActiveTab] = useState<'form' | 'json_upload' | 'manage_ewb' | 'profiles'>(initialTab);

  // ---------------------------------------------------------------------------
  // Profile & Credentials State (Multi-Company Profiles)
  // ---------------------------------------------------------------------------
  const [savedProfiles, setSavedProfiles] = useState<any[]>([]);
  const [selectedProfileId, setSelectedProfileId] = useState<string>('');
  const [gstin, setGstin] = useState<string>('');
  const [username, setUsername] = useState<string>('');
  const [password, setPassword] = useState<string>('');
  const [fromPlace, setFromPlace] = useState<string>('Delhi');
  const [fromPincode, setFromPincode] = useState<string>('110006');
  const [profileLabel, setProfileLabel] = useState<string>('Primary Business Profile');
  const [isDefaultProfile, setIsDefaultProfile] = useState<boolean>(true);
  const [isSavingProfile, setIsSavingProfile] = useState<boolean>(false);
  const [profileSaveSuccess, setProfileSaveSuccess] = useState<string | null>(null);

  // ---------------------------------------------------------------------------
  // Form Generation State (Tab 1)
  // ---------------------------------------------------------------------------
  const [vehicleNumber, setVehicleNumber] = useState<string>('');
  const [transDistance, setTransDistance] = useState<number>(50);
  const [testMode, setTestMode] = useState<boolean>(false);
  const [saveForFuture, setSaveForFuture] = useState<boolean>(true);

  // ---------------------------------------------------------------------------
  // Standalone JSON Upload State (Tab 2)
  // ---------------------------------------------------------------------------
  const [jsonInputMode, setJsonInputMode] = useState<'upload' | 'paste'>('upload');
  const [uploadedJsonString, setUploadedJsonString] = useState<string>('');
  const [jsonFileName, setJsonFileName] = useState<string>('');
  const [parsedJsonPayload, setParsedJsonPayload] = useState<any | null>(null);
  const [jsonParseError, setJsonParseError] = useState<string | null>(null);

  // ---------------------------------------------------------------------------
  // Lifecycle Management State (Tab 3: Update Vehicle, Transporter, Cancel)
  // ---------------------------------------------------------------------------
  const [manageSubTab, setManageSubTab] = useState<'vehicle' | 'transporter' | 'cancel'>('vehicle');
  const [manageEwbNo, setManageEwbNo] = useState<string>('');
  const [newVehicleNo, setNewVehicleNo] = useState<string>('');
  const [vehReasonCode, setVehReasonCode] = useState<string>('2'); // 1: Break Down, 2: Transhipment, 3: Others, 4: First Time
  const [vehFromPlace, setVehFromPlace] = useState<string>('Delhi');
  const [vehFromState, setVehFromState] = useState<number>(7);
  const [newTransporterId, setNewTransporterId] = useState<string>('');
  const [cancelReasonCode, setCancelReasonCode] = useState<string>('2'); // 1: Duplicate, 2: Order Cancelled, 3: Data Entry Error, 4: Others
  const [cancelRemarks, setCancelRemarks] = useState<string>('Order cancelled by consignee/customer');
  const [isExecutingManage, setIsExecutingManage] = useState<boolean>(false);
  const [manageSuccessMsg, setManageSuccessMsg] = useState<string | null>(null);

  // ---------------------------------------------------------------------------
  // Status, Telemetry & Download
  // ---------------------------------------------------------------------------
  const [creditsRemaining, setCreditsRemaining] = useState<number | null>(null);
  const [isValidating, setIsValidating] = useState<boolean>(false);
  const [isGenerating, setIsGenerating] = useState<boolean>(false);
  const [isDownloadingPdf, setIsDownloadingPdf] = useState<boolean>(false);
  const [generalError, setGeneralError] = useState<string | null>(null);

  const [validationResult, setValidationResult] = useState<{
    tested: boolean;
    valid?: boolean;
    errors?: any[];
    warnings?: any[];
    message?: string;
  } | null>(null);

  const [generatedEwb, setGeneratedEwb] = useState<{
    ewaybill_no?: string;
    ewaybill_date?: string;
    valid_upto?: string;
    test_mode?: boolean;
    message?: string;
  } | null>(null);

  // On Modal Open
  useEffect(() => {
    if (!isOpen) return;

    fetchInitialData();

    if (billData) {
      setVehicleNumber(sanitizeVehicleNumber(billData.vehicleNumber || ''));
      if (billData.sellerGstin) setGstin(billData.sellerGstin.trim().toUpperCase());
      if (billData.eWayBillNo) {
        setManageEwbNo(billData.eWayBillNo);
        setGeneratedEwb({
          ewaybill_no: billData.eWayBillNo,
          message: 'Existing E-Way Bill found for this invoice.',
        });
      } else {
        setGeneratedEwb(null);
      }
    }

    setValidationResult(null);
    setGeneralError(null);
    setManageSuccessMsg(null);
  }, [isOpen, billData]);

  const fetchInitialData = async () => {
    try {
      const res = await fetch('/api/billing/ewaybill');
      if (res.ok) {
        const data = await res.json();
        if (data.credentials && data.credentials.length > 0) {
          setSavedProfiles(data.credentials);
          const def = data.credentials.find((c: any) => c.isDefault) || data.credentials[0];
          if (def && !selectedProfileId) {
            applyProfile(def);
          }
        }
        if (data.stats && data.stats.credits_remaining !== undefined) {
          setCreditsRemaining(data.stats.credits_remaining);
        } else {
          setCreditsRemaining(60);
        }
      }
    } catch (err) {
      console.warn('Failed to fetch e-way settings:', err);
    }
  };

  const applyProfile = (p: any) => {
    setSelectedProfileId(p.id);
    setGstin(p.gstin);
    setUsername(p.gstin_username);
    setFromPlace(p.fromPlace || 'Delhi');
    setFromPincode(p.fromPincode || '110006');
    setVehFromPlace(p.fromPlace || 'Delhi');
    setVehFromState(p.fromStateCode || 7);
  };

  const handleSelectProfile = (id: string) => {
    const found = savedProfiles.find((p) => p.id === id);
    if (found) {
      applyProfile(found);
    }
  };

  // Save / Update Company Profile
  const handleSaveProfile = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!profileLabel.trim() || !gstin.trim() || !username.trim()) {
      setGeneralError('Please enter Company Profile Label, GSTIN and Portal Username.');
      return;
    }

    setIsSavingProfile(true);
    setProfileSaveSuccess(null);
    setGeneralError(null);

    try {
      const res = await fetch('/api/billing/ewaybill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'save_credential',
          id: selectedProfileId || undefined,
          label: profileLabel.trim(),
          gstin: gstin.trim().toUpperCase(),
          gstin_username: username.trim(),
          password: password.trim(),
          fromPlace: fromPlace.trim(),
          fromPincode: fromPincode.trim(),
          fromStateCode: 7,
          isDefault: isDefaultProfile,
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save profile');

      setProfileSaveSuccess(`✓ Profile "${profileLabel}" saved successfully!`);
      await fetchInitialData();
      setTimeout(() => setProfileSaveSuccess(null), 4000);
    } catch (err: any) {
      setGeneralError(err?.message || 'Error saving credential profile');
    } finally {
      setIsSavingProfile(false);
    }
  };

  // Delete Profile
  const handleDeleteProfile = async (id: string) => {
    if (!window.confirm('Are you sure you want to delete this company profile?')) return;
    try {
      const res = await fetch('/api/billing/ewaybill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'delete_credential', id }),
      });
      if (res.ok) {
        if (selectedProfileId === id) setSelectedProfileId('');
        await fetchInitialData();
      }
    } catch (err: any) {
      alert(err?.message || 'Failed to delete profile');
    }
  };

  // Test Credentials with government portal for free (0 credits)
  const [isTestingCreds, setIsTestingCreds] = useState<boolean>(false);
  const [testCredsMsg, setTestCredsMsg] = useState<{ success: boolean; message: string } | null>(null);

  const handleTestCredentials = async () => {
    if (!gstin.trim() || !username.trim() || !password.trim()) {
      alert('Please enter GSTIN, API Username, and API Password to test.');
      return;
    }

    setIsTestingCreds(true);
    setTestCredsMsg(null);
    setGeneralError(null);

    try {
      const res = await fetch('/api/billing/ewaybill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'test_credentials',
          credentialId: selectedProfileId || undefined,
          gstin: gstin.trim().toUpperCase(),
          gstin_username: username.trim(),
          password: password.trim(),
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to verify API credentials on government portal.');
      }

      setTestCredsMsg({
        success: true,
        message: data.message || '✓ 100% Verified! GSP API credentials are valid and ready to generate E-Way Bills without OTP.',
      });
    } catch (err: any) {
      setTestCredsMsg({
        success: false,
        message: err?.message || 'Credentials test failed. Please verify that GSP is set to "Chartered Information Systems Private Limited".',
      });
    } finally {
      setIsTestingCreds(false);
    }
  };

  // Build current NIC payload from billData (Tab 1)
  const buildCurrentPayload = () => {
    const cleanVeh = sanitizeVehicleNumber(vehicleNumber || billData?.vehicleNumber || 'DL01AB1234');
    const docNo = String(billData?.billNumber || billData?.receipt || 'INV-001')
      .replace(/[^a-zA-Z0-9\-_/]/g, '')
      .slice(0, 16);

    const todayDate = new Date();
    const formattedDate = `${String(todayDate.getDate()).padStart(2, '0')}/${String(todayDate.getMonth() + 1).padStart(2, '0')}/${todayDate.getFullYear()}`;

    const taxableVal = Number(billData?.taxableValue || 1000);
    const isDelhi = String(billData?.consigneeState || billData?.buyerState || 'Delhi')
      .toLowerCase()
      .includes('delhi');
    const cgstVal = isDelhi ? Number(billData?.cgstAmount || (taxableVal * 0.09).toFixed(2)) : 0;
    const sgstVal = isDelhi ? Number(billData?.sgstAmount || (taxableVal * 0.09).toFixed(2)) : 0;
    const igstVal = !isDelhi ? Number(billData?.igstAmount || (taxableVal * 0.18).toFixed(2)) : 0;
    const totInvVal = Number(billData?.totalAmount || taxableVal + cgstVal + sgstVal + igstVal);

    const toPincodeRaw =
      String(billData?.consigneeAddress || billData?.buyerAddress || '').match(/\b\d{6}\b/)?.[0] || '110001';

    return {
      supplyType: 'O',
      subSupplyType: 1,
      docType: 'INV',
      docNo,
      docDate: formattedDate,
      fromGstin: gstin || '07AAIHH1727F1ZH',
      fromTrdName: billData?.sellerName || 'Consignor Company',
      fromAddr1: billData?.sellerAddress || 'Delhi Warehouse',
      fromPlace: billData?.sellerCity || fromPlace || 'Delhi',
      fromPincode: Number(fromPincode) || 110006,
      fromStateCode: 7,
      actFromStateCode: 7,
      toGstin: (billData?.consigneeGstin || billData?.buyerGstin || 'URP').toUpperCase(),
      toTrdName: billData?.consigneeName || billData?.party || 'Consignee',
      toAddr1: billData?.consigneeAddress || 'Destination Address',
      toPlace: billData?.destination || 'Delhi',
      toPincode: Number(toPincodeRaw) || 110001,
      toStateCode: isDelhi ? 7 : 8,
      actToStateCode: isDelhi ? 7 : 8,
      transactionType: 1,
      transDistance: Number(transDistance) || 50,
      totalValue: taxableVal,
      cgstValue: cgstVal,
      sgstValue: sgstVal,
      igstValue: igstVal,
      totInvValue: totInvVal,
      vehicleNo: cleanVeh,
      vehicleType: 'R',
      itemList: Array.isArray(billData?.items) && billData.items.length > 0
        ? billData.items.map((it: any) => ({
            productName: it.description || 'Cargo Item',
            productDesc: it.description || 'Cargo Item',
            hsnCode: Number(String(it.hsnCode || '39269099').replace(/\D/g, '')) || 39269099,
            quantity: Number(it.quantity || 1),
            qtyUnit: it.unit || 'PCS',
            taxableAmount: Number(it.amount || taxableVal),
            cgstRate: isDelhi ? 9 : 0,
            sgstRate: isDelhi ? 9 : 0,
            igstRate: !isDelhi ? 18 : 0,
            cessRate: 0,
          }))
        : [
            {
              productName: billData?.commodity || 'Commercial Cargo',
              productDesc: billData?.commodity || 'Commercial Cargo',
              hsnCode: Number(String(billData?.hsnCode || '39269099').replace(/\D/g, '')) || 39269099,
              quantity: Number(billData?.totalCartons || 1),
              qtyUnit: 'PCS',
              taxableAmount: taxableVal,
              cgstRate: isDelhi ? 9 : 0,
              sgstRate: isDelhi ? 9 : 0,
              igstRate: !isDelhi ? 18 : 0,
              cessRate: 0,
            },
          ],
    };
  };

  // Handle JSON File Selection (Tab 2)
  const handleJsonFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setJsonFileName(file.name);
    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const text = String(event.target?.result || '');
        setUploadedJsonString(text);
        const parsed = JSON.parse(text);
        // Normalize payload: If wrapped under { payload: ... }, unwrap it
        const actualPayload = parsed.payload ? parsed.payload : parsed;
        setParsedJsonPayload(actualPayload);
        setJsonParseError(null);
      } catch (err: any) {
        setJsonParseError(`Invalid JSON format: ${err.message}`);
        setParsedJsonPayload(null);
      }
    };
    reader.readAsText(file);
  };

  // Handle Raw JSON Paste (Tab 2)
  const handleJsonPasteChange = (val: string) => {
    setUploadedJsonString(val);
    if (!val.trim()) {
      setParsedJsonPayload(null);
      setJsonParseError(null);
      return;
    }
    try {
      const parsed = JSON.parse(val);
      const actualPayload = parsed.payload ? parsed.payload : parsed;
      setParsedJsonPayload(actualPayload);
      setJsonParseError(null);
    } catch (err: any) {
      setJsonParseError(`Invalid JSON syntax: ${err.message}`);
      setParsedJsonPayload(null);
    }
  };

  // 1. Free Pre-Validation (0 Credits Consumed)
  const handlePreValidate = async (customPayload?: any) => {
    setGeneralError(null);
    setValidationResult(null);
    setIsValidating(true);

    const payloadToValidate = customPayload || (activeTab === 'json_upload' ? parsedJsonPayload : buildCurrentPayload());

    if (!payloadToValidate) {
      setGeneralError('Please upload or enter a valid JSON payload first.');
      setIsValidating(false);
      return;
    }

    try {
      const res = await fetch('/api/billing/ewaybill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'validate',
          payload: payloadToValidate,
        }),
      });

      const data = await res.json();
      setValidationResult({
        tested: true,
        valid: data.valid,
        errors: data.errors || [],
        warnings: data.warnings || [],
        message: data.valid
          ? '✓ 100% Free Schema Pre-Validation Passed! JSON is compliant with NIC Government standards.'
          : '⚠️ Schema Pre-Validation Failed. Please fix the highlighted issues before generating.',
      });
    } catch (err: any) {
      setGeneralError(err?.message || 'Pre-validation service error');
    } finally {
      setIsValidating(false);
    }
  };

  // 2. Generate Official E-Way Bill
  const handleGenerateOfficialEwb = async (customPayload?: any) => {
    if (!gstin.trim() || !username.trim()) {
      setGeneralError('Please enter GSTIN and E-Way Bill Portal API Username, or select a saved Company Profile.');
      return;
    }

    const payloadToUse = customPayload || (activeTab === 'json_upload' ? parsedJsonPayload : buildCurrentPayload());

    if (!payloadToUse) {
      setGeneralError('No valid E-Way Bill data found to submit.');
      return;
    }

    setIsGenerating(true);
    setGeneralError(null);

    try {
      // Auto-save credentials if requested
      if (saveForFuture && (!selectedProfileId || password)) {
        handleSaveProfile();
      }

      const res = await fetch('/api/billing/ewaybill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'generate',
          billId: billData?._id,
          credentialId: selectedProfileId || undefined,
          gstin: gstin.trim().toUpperCase(),
          gstin_username: username.trim(),
          password: password.trim(),
          payload: payloadToUse,
          test_mode: testMode,
          vehicleNumber: vehicleNumber || payloadToUse.vehicleNo,
          transDistance,
        }),
      });

      const data = await res.json();

      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to generate E-Way Bill');
      }

      setGeneratedEwb({
        ewaybill_no: data.ewaybill_no,
        ewaybill_date: data.ewaybill_date,
        valid_upto: data.valid_upto,
        test_mode: data.test_mode,
        message: data.message || `Official E-Way Bill ${data.ewaybill_no} successfully generated!`,
      });

      setManageEwbNo(data.ewaybill_no);

      if (data.credits_remaining !== undefined) {
        setCreditsRemaining(data.credits_remaining);
      }

      if (onSuccess && data.ewaybill_no) {
        onSuccess(data.ewaybill_no);
      }
    } catch (err: any) {
      setGeneralError(err?.message || 'Error occurred while generating E-Way Bill');
    } finally {
      setIsGenerating(false);
    }
  };

  // 3. Download Official Government PDF
  const handleDownloadOfficialPdf = async () => {
    const ewbNo = generatedEwb?.ewaybill_no || manageEwbNo || billData?.eWayBillNo;
    if (!ewbNo) return;

    setIsDownloadingPdf(true);
    try {
      const res = await fetch('/api/billing/ewaybill/pdf', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ewaybill_no: ewbNo,
          gstin,
          gstin_username: username,
          password,
          test_mode: Boolean(generatedEwb?.test_mode || testMode),
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.pdf_base64) {
        throw new Error(data.error || 'Failed to download official PDF');
      }

      const link = document.createElement('a');
      link.href = `data:application/pdf;base64,${data.pdf_base64}`;
      link.download = `Official_EWayBill_${ewbNo}.pdf`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } catch (err: any) {
      alert(err?.message || 'Failed to download official E-Way Bill PDF');
    } finally {
      setIsDownloadingPdf(false);
    }
  };

  // 4. Update Vehicle (Part-B) Execution
  const handleExecuteVehicleUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manageEwbNo.trim() || !newVehicleNo.trim()) {
      alert('E-Way Bill Number and New Vehicle Number are required.');
      return;
    }

    setIsExecutingManage(true);
    setManageSuccessMsg(null);
    setGeneralError(null);

    try {
      const res = await fetch('/api/billing/ewaybill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'update_vehicle',
          credentialId: selectedProfileId || undefined,
          gstin,
          gstin_username: username,
          password,
          ewaybill_no: manageEwbNo.trim(),
          vehicle_no: newVehicleNo.trim(),
          from_place: vehFromPlace.trim(),
          from_state: vehFromState,
          reason_code: vehReasonCode,
          test_mode: testMode,
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'Vehicle update failed');

      setManageSuccessMsg(data.message || `Vehicle ${newVehicleNo} successfully updated on E-Way Bill ${manageEwbNo}`);
      if (data.credits_remaining !== undefined) setCreditsRemaining(data.credits_remaining);
    } catch (err: any) {
      setGeneralError(err?.message || 'Failed to update vehicle');
    } finally {
      setIsExecutingManage(false);
    }
  };

  // 5. Cancel E-Way Bill Execution
  const handleExecuteCancelEwb = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manageEwbNo.trim()) {
      alert('E-Way Bill Number is required.');
      return;
    }
    if (!window.confirm(`Are you sure you want to officially cancel E-Way Bill ${manageEwbNo}? This action is irreversible on government records.`)) {
      return;
    }

    setIsExecutingManage(true);
    setManageSuccessMsg(null);
    setGeneralError(null);

    try {
      const res = await fetch('/api/billing/ewaybill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'cancel',
          credentialId: selectedProfileId || undefined,
          gstin,
          gstin_username: username,
          password,
          ewaybill_no: manageEwbNo.trim(),
          cancel_reason_code: cancelReasonCode,
          cancel_remarks: cancelRemarks.trim(),
          test_mode: testMode,
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'Cancellation failed');

      setManageSuccessMsg(data.message || `E-Way Bill ${manageEwbNo} officially CANCELLED.`);
      if (data.credits_remaining !== undefined) setCreditsRemaining(data.credits_remaining);
    } catch (err: any) {
      setGeneralError(err?.message || 'Failed to cancel E-Way Bill');
    } finally {
      setIsExecutingManage(false);
    }
  };

  // 6. Update Transporter Execution
  const handleExecuteTransporterUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manageEwbNo.trim() || !newTransporterId.trim()) {
      alert('E-Way Bill Number and New Transporter ID are required.');
      return;
    }

    setIsExecutingManage(true);
    setManageSuccessMsg(null);
    setGeneralError(null);

    try {
      const res = await fetch('/api/billing/ewaybill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'update_transporter',
          credentialId: selectedProfileId || undefined,
          gstin,
          gstin_username: username,
          password,
          ewaybill_no: manageEwbNo.trim(),
          transporter_id: newTransporterId.trim().toUpperCase(),
          test_mode: testMode,
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'Transporter update failed');

      setManageSuccessMsg(data.message || `Transporter ID updated to ${newTransporterId}`);
      if (data.credits_remaining !== undefined) setCreditsRemaining(data.credits_remaining);
    } catch (err: any) {
      setGeneralError(err?.message || 'Failed to update transporter');
    } finally {
      setIsExecutingManage(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-2.5 sm:p-5 bg-black/85 backdrop-blur-md animate-in fade-in duration-200 overflow-y-auto">
      <div className="bg-slate-900 border-2 border-amber-500/60 rounded-3xl max-w-3xl w-full shadow-2xl overflow-hidden flex flex-col my-auto max-h-[94vh]">
        {/* Sticky Header */}
        <div className="p-4 sm:p-5 border-b border-slate-800 bg-slate-950/90 flex items-center justify-between flex-shrink-0">
          <div className="flex items-center space-x-3">
            <div className="p-2.5 bg-gradient-to-br from-amber-500 to-yellow-600 rounded-2xl text-slate-950 font-black shadow-lg shadow-amber-500/30">
              <Zap className="w-5 h-5 sm:w-6 sm:h-6 fill-current" />
            </div>
            <div>
              <div className="flex items-center space-x-2 flex-wrap">
                <h3 className="text-sm sm:text-base font-black text-white">Government E-Way Bill Studio</h3>
                <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 font-bold text-[10px] border border-emerald-500/30">
                  Official NIC API
                </span>
              </div>
              <p className="text-[11px] text-slate-400">
                Generate via Form, Upload JSON directly, Update Vehicle (Part-B) &amp; Cancel Bills
              </p>
            </div>
          </div>

          <div className="flex items-center space-x-2">
            {/* Credit Tracker Badge */}
            <div className="hidden sm:flex items-center space-x-1.5 px-3 py-1 bg-amber-950/70 border border-amber-500/40 rounded-xl text-amber-300 text-xs font-bold shadow-sm">
              <Coins className="w-3.5 h-3.5 text-amber-400" />
              <span>Credits: <strong className="text-white font-mono">{creditsRemaining !== null ? creditsRemaining : 60}</strong></span>
            </div>

            <button
              type="button"
              onClick={onClose}
              className="p-1.5 text-slate-400 hover:text-white rounded-xl hover:bg-slate-800 transition cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Studio Top Navigation Bar (Tabs) */}
        <div className="flex items-center px-4 pt-3 border-b border-slate-800 bg-slate-950/50 gap-2 overflow-x-auto">
          <button
            type="button"
            onClick={() => setActiveTab('form')}
            className={`px-3.5 py-2 rounded-t-xl text-xs font-bold transition flex items-center space-x-1.5 whitespace-nowrap border-b-2 ${
              activeTab === 'form'
                ? 'border-amber-400 text-amber-300 bg-amber-500/10'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <Truck className="w-3.5 h-3.5" />
            <span>Single Bill Mode</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('json_upload')}
            className={`px-3.5 py-2 rounded-t-xl text-xs font-bold transition flex items-center space-x-1.5 whitespace-nowrap border-b-2 ${
              activeTab === 'json_upload'
                ? 'border-amber-400 text-amber-300 bg-amber-500/10'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <Upload className="w-3.5 h-3.5 text-amber-400" />
            <span>📁 Direct JSON Upload &amp; Generate</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('manage_ewb')}
            className={`px-3.5 py-2 rounded-t-xl text-xs font-bold transition flex items-center space-x-1.5 whitespace-nowrap border-b-2 ${
              activeTab === 'manage_ewb'
                ? 'border-amber-400 text-amber-300 bg-amber-500/10'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <RotateCw className="w-3.5 h-3.5 text-cyan-400" />
            <span>🛠️ Update Vehicle / Cancel</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('profiles')}
            className={`px-3.5 py-2 rounded-t-xl text-xs font-bold transition flex items-center space-x-1.5 whitespace-nowrap border-b-2 ${
              activeTab === 'profiles'
                ? 'border-amber-400 text-amber-300 bg-amber-500/10'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <Building className="w-3.5 h-3.5 text-emerald-400" />
            <span>🏢 Company Profiles</span>
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="p-4 sm:p-6 overflow-y-auto space-y-4 text-xs">
          {/* Universal Company Profile Selector (Applies to all tabs) */}
          <div className="p-3.5 bg-slate-950/70 border border-slate-800 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center space-x-2.5">
              <Building className="w-4 h-4 text-amber-400 shrink-0" />
              <div>
                <span className="text-[11px] font-bold text-slate-300 block">Filing Company Profile:</span>
                <span className="text-[10px] text-slate-400">Choose which company credentials file this E-Way Bill</span>
              </div>
            </div>

            <div className="flex items-center gap-2">
              {savedProfiles.length > 0 ? (
                <select
                  value={selectedProfileId}
                  onChange={(e) => handleSelectProfile(e.target.value)}
                  className="px-3 py-1.5 bg-slate-900 border border-slate-700 rounded-xl text-xs text-white font-bold outline-none cursor-pointer"
                >
                  {savedProfiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label} ({p.gstin})
                    </option>
                  ))}
                </select>
              ) : (
                <span className="text-[11px] text-amber-400 font-medium">No saved profiles yet.</span>
              )}

              <button
                type="button"
                onClick={() => setActiveTab('profiles')}
                className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-xl text-[11px] font-bold transition whitespace-nowrap"
              >
                + Add / Manage
              </button>
            </div>
          </div>

          {/* ========================================================================= */}
          {/* TAB 1: SINGLE BILL FORM GENERATION                                        */}
          {/* ========================================================================= */}
          {activeTab === 'form' && (
            <div className="space-y-4 animate-fadeIn">
              {/* Bill Details Chip */}
              {billData && (
                <div className="p-3 bg-slate-950/90 border border-slate-800 rounded-2xl grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                  <div>
                    <span className="text-slate-400 block">Bill Number:</span>
                    <strong className="text-white font-mono">{billData.billNumber || billData.receipt || 'Draft'}</strong>
                  </div>
                  <div>
                    <span className="text-slate-400 block">Consignee:</span>
                    <strong className="text-white truncate block">{billData.consigneeName || billData.party || 'General'}</strong>
                  </div>
                  <div>
                    <span className="text-slate-400 block">Destination:</span>
                    <strong className="text-white">{billData.destination || billData.consigneeState || 'Delhi'}</strong>
                  </div>
                  <div>
                    <span className="text-slate-400 block">Total Amount:</span>
                    <strong className="text-emerald-400 font-mono">₹{Number(billData.totalAmount || 0).toLocaleString('en-IN')}</strong>
                  </div>
                </div>
              )}

              {/* Transit Parameters */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-4 bg-slate-950/50 border border-slate-800/80 rounded-2xl">
                <div>
                  <label className="text-[11px] font-bold text-slate-300 block mb-1">Vehicle Number (Part-B):</label>
                  <input
                    type="text"
                    value={vehicleNumber}
                    onChange={(e) => setVehicleNumber(sanitizeVehicleNumber(e.target.value))}
                    placeholder="e.g. DL01AB1234"
                    className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs font-mono font-bold uppercase text-white focus:outline-none focus:ring-2 focus:ring-amber-500"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold text-slate-300 block mb-1">Transit Distance (KM):</label>
                  <input
                    type="number"
                    value={transDistance}
                    onChange={(e) => setTransDistance(Number(e.target.value) || 50)}
                    placeholder="e.g. 50"
                    className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs font-mono font-bold text-white focus:outline-none focus:ring-2 focus:ring-amber-500"
                  />
                </div>
              </div>

              {/* Action Buttons */}
              <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-2">
                <button
                  type="button"
                  disabled={isValidating}
                  onClick={() => handlePreValidate()}
                  className="w-full sm:w-auto px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-bold transition flex items-center justify-center space-x-1.5"
                >
                  <ShieldCheck className="w-4 h-4 text-emerald-400" />
                  <span>{isValidating ? 'Validating...' : '🔍 Pre-Validate (Free 0 Credits)'}</span>
                </button>

                <div className="flex items-center gap-2 w-full sm:w-auto">
                  <button
                    type="button"
                    disabled={isGenerating}
                    onClick={() => handleGenerateOfficialEwb()}
                    className="w-full sm:w-auto px-6 py-2.5 rounded-xl bg-gradient-to-r from-amber-500 via-amber-400 to-yellow-500 hover:from-amber-400 hover:to-yellow-400 text-slate-950 text-xs font-black transition shadow-lg shadow-amber-500/20 flex items-center justify-center space-x-2"
                  >
                    <Zap className="w-4 h-4 fill-current text-slate-950" />
                    <span>{isGenerating ? 'Filing with NIC...' : '⚡ Generate Official E-Way Bill'}</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* ========================================================================= */}
          {/* TAB 2: STANDALONE DIRECT JSON UPLOAD & GENERATE                           */}
          {/* ========================================================================= */}
          {activeTab === 'json_upload' && (
            <div className="space-y-4 animate-fadeIn">
              <div className="bg-gradient-to-r from-indigo-950/60 via-slate-950 to-blue-950/40 p-4 border border-indigo-500/30 rounded-2xl">
                <h4 className="text-xs font-black text-white flex items-center space-x-1.5">
                  <FileCode className="w-4 h-4 text-indigo-400" />
                  <span>Upload Existing E-Way Bill JSON File</span>
                </h4>
                <p className="text-[11px] text-slate-300 mt-1">
                  Upload any pre-generated or offline government E-Way Bill JSON. The system will pre-validate it against government schema (0 credits) and submit it using your selected Company Profile.
                </p>
              </div>

              {/* Mode Toggle: File Upload vs Raw Text */}
              <div className="flex items-center space-x-2">
                <button
                  type="button"
                  onClick={() => setJsonInputMode('upload')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center space-x-1.5 ${
                    jsonInputMode === 'upload' ? 'bg-amber-500 text-slate-950' : 'bg-slate-800 text-slate-400'
                  }`}
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>Upload .json File</span>
                </button>
                <button
                  type="button"
                  onClick={() => setJsonInputMode('paste')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center space-x-1.5 ${
                    jsonInputMode === 'paste' ? 'bg-amber-500 text-slate-950' : 'bg-slate-800 text-slate-400'
                  }`}
                >
                  <FileCode className="w-3.5 h-3.5" />
                  <span>Paste Raw JSON</span>
                </button>
              </div>

              {jsonInputMode === 'upload' ? (
                <label className="border-2 border-dashed border-slate-700 hover:border-amber-500/60 rounded-2xl p-6 flex flex-col items-center justify-center text-center cursor-pointer transition bg-slate-950/40">
                  <Upload className="w-8 h-8 text-amber-400 mb-2 animate-bounce" />
                  <span className="font-bold text-white text-xs">
                    {jsonFileName ? `✓ Selected: ${jsonFileName}` : 'Click to browse or drop .json file here'}
                  </span>
                  <span className="text-[10px] text-slate-400 mt-1">Government JSON Schema Compliant</span>
                  <input
                    type="file"
                    accept=".json,application/json"
                    onChange={handleJsonFileUpload}
                    className="hidden"
                  />
                </label>
              ) : (
                <div>
                  <label className="text-[11px] font-bold text-slate-300 block mb-1">Paste Raw E-Way Bill JSON:</label>
                  <textarea
                    rows={7}
                    value={uploadedJsonString}
                    onChange={(e) => handleJsonPasteChange(e.target.value)}
                    placeholder='{"supplyType": "O", "docType": "INV", "docNo": "INV-1001", "totalValue": 55000, ...}'
                    className="w-full p-3 bg-slate-950 border border-slate-700 rounded-xl text-xs font-mono text-emerald-300 focus:outline-none focus:ring-2 focus:ring-amber-500"
                  />
                </div>
              )}

              {jsonParseError && (
                <div className="p-2.5 bg-red-950/80 border border-red-500/60 rounded-xl text-red-200 text-xs flex items-center space-x-2">
                  <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
                  <span>{jsonParseError}</span>
                </div>
              )}

              {/* JSON Summary Preview */}
              {parsedJsonPayload && (
                <div className="p-3 bg-slate-950 border border-slate-800 rounded-2xl space-y-2">
                  <div className="flex items-center justify-between text-xs font-black text-amber-400">
                    <span>Parsed JSON Inspection</span>
                    <span className="px-2 py-0.5 bg-emerald-500/20 text-emerald-300 text-[10px] rounded-full">
                      Valid Syntax
                    </span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                    <div>
                      <span className="text-slate-400 block">Doc No / Date:</span>
                      <strong className="text-white font-mono">{parsedJsonPayload.docNo || '—'} ({parsedJsonPayload.docDate || '—'})</strong>
                    </div>
                    <div>
                      <span className="text-slate-400 block">From GSTIN:</span>
                      <strong className="text-white font-mono">{parsedJsonPayload.fromGstin || gstin || '—'}</strong>
                    </div>
                    <div>
                      <span className="text-slate-400 block">To GSTIN:</span>
                      <strong className="text-white font-mono">{parsedJsonPayload.toGstin || 'URP'}</strong>
                    </div>
                    <div>
                      <span className="text-slate-400 block">Total Invoice Value:</span>
                      <strong className="text-emerald-400 font-mono">₹{Number(parsedJsonPayload.totInvValue || parsedJsonPayload.totalValue || 0).toLocaleString('en-IN')}</strong>
                    </div>
                  </div>
                </div>
              )}

              {/* Action Buttons for JSON Upload */}
              <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-2">
                <button
                  type="button"
                  disabled={isValidating || !parsedJsonPayload}
                  onClick={() => handlePreValidate(parsedJsonPayload)}
                  className="w-full sm:w-auto px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 border border-slate-700 text-slate-200 text-xs font-bold transition flex items-center justify-center space-x-1.5"
                >
                  <ShieldCheck className="w-4 h-4 text-emerald-400" />
                  <span>{isValidating ? 'Checking Schema...' : '🔍 Pre-Validate JSON (0 Credits Free)'}</span>
                </button>

                <button
                  type="button"
                  disabled={isGenerating || !parsedJsonPayload}
                  onClick={() => handleGenerateOfficialEwb(parsedJsonPayload)}
                  className="w-full sm:w-auto px-6 py-2.5 rounded-xl bg-gradient-to-r from-amber-500 via-amber-400 to-yellow-500 hover:from-amber-400 hover:to-yellow-400 disabled:opacity-40 text-slate-950 text-xs font-black transition shadow-lg shadow-amber-500/20 flex items-center justify-center space-x-2"
                >
                  <Zap className="w-4 h-4 fill-current text-slate-950" />
                  <span>{isGenerating ? 'Generating E-Way Bill...' : '⚡ Generate E-Way Bill from JSON'}</span>
                </button>
              </div>
            </div>
          )}

          {/* ========================================================================= */}
          {/* TAB 3: MANAGE ACTIVE E-WAY BILL (Update Vehicle, Transporter, Cancel)     */}
          {/* ========================================================================= */}
          {activeTab === 'manage_ewb' && (
            <div className="space-y-4 animate-fadeIn">
              {/* E-Way Bill Target Number Input */}
              <div className="p-3.5 bg-slate-950/70 border border-slate-800 rounded-2xl">
                <label className="text-[11px] font-bold text-amber-300 block mb-1">Target E-Way Bill Number *</label>
                <input
                  type="text"
                  value={manageEwbNo}
                  onChange={(e) => setManageEwbNo(e.target.value.trim())}
                  placeholder="e.g. 751656900676"
                  className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs font-mono font-bold text-white tracking-wider focus:outline-none focus:ring-2 focus:ring-amber-500"
                />
              </div>

              {/* Sub-tabs for Manage */}
              <div className="flex items-center space-x-2 border-b border-slate-800 pb-2">
                <button
                  type="button"
                  onClick={() => setManageSubTab('vehicle')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition ${
                    manageSubTab === 'vehicle' ? 'bg-cyan-500 text-slate-950' : 'bg-slate-800 text-slate-400'
                  }`}
                >
                  🚛 Update Vehicle (Part-B)
                </button>
                <button
                  type="button"
                  onClick={() => setManageSubTab('transporter')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition ${
                    manageSubTab === 'transporter' ? 'bg-indigo-500 text-white' : 'bg-slate-800 text-slate-400'
                  }`}
                >
                  🏢 Update Transporter ID
                </button>
                <button
                  type="button"
                  onClick={() => setManageSubTab('cancel')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition ${
                    manageSubTab === 'cancel' ? 'bg-red-500 text-white' : 'bg-slate-800 text-slate-400'
                  }`}
                >
                  🚫 Cancel E-Way Bill
                </button>
              </div>

              {/* 1. Update Vehicle Sub-Tab */}
              {manageSubTab === 'vehicle' && (
                <form onSubmit={handleExecuteVehicleUpdate} className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="text-[11px] font-bold text-slate-300 block mb-1">New Vehicle Number *</label>
                      <input
                        type="text"
                        value={newVehicleNo}
                        onChange={(e) => setNewVehicleNo(sanitizeVehicleNumber(e.target.value))}
                        placeholder="e.g. HR55AB1234"
                        className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs font-mono font-bold uppercase text-white"
                        required
                      />
                    </div>
                    <div>
                      <label className="text-[11px] font-bold text-slate-300 block mb-1">Reason for Change *</label>
                      <select
                        value={vehReasonCode}
                        onChange={(e) => setVehReasonCode(e.target.value)}
                        className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs text-white"
                      >
                        <option value="1">1: Vehicle Breakdown</option>
                        <option value="2">2: Transhipment (Hub Transfer)</option>
                        <option value="3">3: Others</option>
                        <option value="4">4: First Time Vehicle Entry</option>
                      </select>
                    </div>
                    <div>
                      <label className="text-[11px] font-bold text-slate-300 block mb-1">Current Transit Place</label>
                      <input
                        type="text"
                        value={vehFromPlace}
                        onChange={(e) => setVehFromPlace(e.target.value)}
                        placeholder="e.g. Jaipur"
                        className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs text-white"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] font-bold text-slate-300 block mb-1">Current State Code</label>
                      <input
                        type="number"
                        value={vehFromState}
                        onChange={(e) => setVehFromState(Number(e.target.value) || 7)}
                        placeholder="e.g. 7 for Delhi, 8 for Rajasthan"
                        className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs text-white"
                      />
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={isExecutingManage}
                    className="px-6 py-2.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-black transition flex items-center space-x-1.5"
                  >
                    <Truck className="w-4 h-4" />
                    <span>{isExecutingManage ? 'Updating Vehicle...' : 'Update Vehicle (Part-B)'}</span>
                  </button>
                </form>
              )}

              {/* 2. Update Transporter Sub-Tab */}
              {manageSubTab === 'transporter' && (
                <form onSubmit={handleExecuteTransporterUpdate} className="space-y-3">
                  <div>
                    <label className="text-[11px] font-bold text-slate-300 block mb-1">New Transporter ID / GSTIN *</label>
                    <input
                      type="text"
                      value={newTransporterId}
                      onChange={(e) => setNewTransporterId(e.target.value.toUpperCase())}
                      placeholder="e.g. 07AAAAA0000A1Z5 or TRANSIN"
                      className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs font-mono font-bold uppercase text-white"
                      required
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={isExecutingManage}
                    className="px-6 py-2.5 rounded-xl bg-indigo-500 hover:bg-indigo-400 text-white text-xs font-black transition flex items-center space-x-1.5"
                  >
                    <Building className="w-4 h-4" />
                    <span>{isExecutingManage ? 'Updating...' : 'Assign / Update Transporter'}</span>
                  </button>
                </form>
              )}

              {/* 3. Cancel E-Way Bill Sub-Tab */}
              {manageSubTab === 'cancel' && (
                <form onSubmit={handleExecuteCancelEwb} className="space-y-3">
                  <div className="p-3 bg-red-950/40 border border-red-500/30 rounded-xl text-red-200 text-xs">
                    ⚠️ Official E-Way Bills can be cancelled only within <strong>24 hours</strong> of generation. Once cancelled, it cannot be reused.
                  </div>

                  <div>
                    <label className="text-[11px] font-bold text-slate-300 block mb-1">Cancellation Reason *</label>
                    <select
                      value={cancelReasonCode}
                      onChange={(e) => setCancelReasonCode(e.target.value)}
                      className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs text-white"
                    >
                      <option value="1">1: Duplicate E-Way Bill</option>
                      <option value="2">2: Order Cancelled</option>
                      <option value="3">3: Data Entry Error</option>
                      <option value="4">4: Others</option>
                    </select>
                  </div>

                  <div>
                    <label className="text-[11px] font-bold text-slate-300 block mb-1">Cancellation Remarks *</label>
                    <input
                      type="text"
                      value={cancelRemarks}
                      onChange={(e) => setCancelRemarks(e.target.value)}
                      placeholder="e.g. Goods cancelled by buyer"
                      className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs text-white"
                      required
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={isExecutingManage}
                    className="px-6 py-2.5 rounded-xl bg-red-600 hover:bg-red-500 text-white text-xs font-black transition flex items-center space-x-1.5"
                  >
                    <Ban className="w-4 h-4" />
                    <span>{isExecutingManage ? 'Cancelling on Portal...' : 'Officially Cancel E-Way Bill'}</span>
                  </button>
                </form>
              )}

              {manageSuccessMsg && (
                <div className="p-3 bg-emerald-950/80 border border-emerald-500/50 rounded-xl text-emerald-200 text-xs font-bold flex items-center space-x-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>{manageSuccessMsg}</span>
                </div>
              )}
            </div>
          )}

          {/* ========================================================================= */}
          {/* TAB 4: COMPANY PROFILES MANAGER                                           */}
          {/* ========================================================================= */}
          {activeTab === 'profiles' && (
            <div className="space-y-4 animate-fadeIn">
              {/* Existing Profiles List */}
              <div className="space-y-2">
                <h4 className="text-xs font-black text-amber-300">Saved Company Profiles:</h4>
                {savedProfiles.length === 0 ? (
                  <p className="text-slate-400 text-xs">No profiles created yet.</p>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {savedProfiles.map((p) => (
                      <div
                        key={p.id}
                        className={`p-3 rounded-2xl border text-xs flex items-center justify-between transition ${
                          selectedProfileId === p.id
                            ? 'bg-amber-950/60 border-amber-400/80'
                            : 'bg-slate-950 border-slate-800'
                        }`}
                      >
                        <div>
                          <div className="flex items-center space-x-2">
                            <strong className="text-white font-bold">{p.label}</strong>
                            {p.isDefault && (
                              <span className="px-1.5 py-0.2 rounded bg-amber-500 text-slate-950 font-black text-[9px] uppercase">
                                Default
                              </span>
                            )}
                          </div>
                          <span className="text-slate-400 font-mono text-[11px] block">{p.gstin}</span>
                          <span className="text-slate-400 text-[10px]">Username: {p.gstin_username}</span>
                        </div>

                        <div className="flex items-center space-x-1.5">
                          <button
                            type="button"
                            onClick={() => applyProfile(p)}
                            className="px-2 py-1 bg-slate-800 hover:bg-slate-700 text-amber-300 rounded-lg text-[10px] font-bold"
                          >
                            Use
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteProfile(p.id)}
                            className="p-1 text-slate-500 hover:text-red-400 transition"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Official GSP Setup Guide Card */}
              <div className="p-4 bg-gradient-to-r from-blue-950/70 via-indigo-950/60 to-slate-900 border-2 border-cyan-500/40 rounded-2xl text-xs space-y-2">
                <div className="flex items-center space-x-2">
                  <ShieldCheck className="w-5 h-5 text-cyan-400 shrink-0" />
                  <strong className="text-white font-bold text-sm">GSP Setup Guide to Bypass OTP for E-Way Bills</strong>
                </div>
                <div className="text-[11px] text-slate-300 space-y-1.5 leading-relaxed">
                  <p>
                    To generate E-Way Bills automatically without needing mobile OTP every time, register a 1-time API User on <a href="https://ewaybillgst.gov.in" target="_blank" rel="noopener noreferrer" className="text-cyan-400 underline font-black">ewaybillgst.gov.in</a>:
                  </p>
                  <ol className="list-decimal pl-5 space-y-1 text-slate-300">
                    <li>Log in at <strong>ewaybillgst.gov.in</strong> with your main admin credentials.</li>
                    <li>In the left sidebar, click <strong>Registration</strong> ➔ <strong>For GSP</strong>.</li>
                    <li>Click <strong>Send OTP</strong> and verify the OTP on mobile (needed only this once!).</li>
                    <li>Click <strong>Add / New</strong>.</li>
                    <li>Under GSP Name dropdown, select: <strong className="text-amber-300 bg-amber-950 px-2 py-0.5 rounded border border-amber-500/40 font-mono">Chartered Information Systems Private Limited</strong>.</li>
                    <li>Create your <strong>API Username</strong> (add suffix like <code>api01</code>) and an alphanumeric <strong>API Password</strong> (letters and digits only, no special characters).</li>
                    <li>Click <strong>Add</strong>. Then enter those exact credentials in the form below!</li>
                  </ol>
                </div>
              </div>

              {/* Add New Profile Form */}
              <form onSubmit={handleSaveProfile} className="p-4 bg-slate-950/70 border border-slate-800 rounded-2xl space-y-3">
                <h4 className="text-xs font-black text-white flex items-center space-x-1.5">
                  <Building className="w-3.5 h-3.5 text-amber-400" />
                  <span>Add / Update Company Profile</span>
                </h4>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="text-[11px] font-bold text-slate-300 block mb-1">Company Profile Label *</label>
                    <input
                      type="text"
                      value={profileLabel}
                      onChange={(e) => setProfileLabel(e.target.value)}
                      placeholder="e.g. US International Logistics"
                      className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs text-white"
                      required
                    />
                  </div>

                  <div>
                    <label className="text-[11px] font-bold text-slate-300 block mb-1">Company GSTIN *</label>
                    <input
                      type="text"
                      value={gstin}
                      onChange={(e) => setGstin(e.target.value.toUpperCase())}
                      placeholder="e.g. 07AAIHH1727F1ZH"
                      className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs font-mono font-bold uppercase text-white"
                      required
                    />
                  </div>

                  <div>
                    <label className="text-[11px] font-bold text-slate-300 block mb-1">Portal API Username *</label>
                    <input
                      type="text"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder="e.g. your_api_username"
                      className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs text-white"
                      required
                    />
                  </div>

                  <div>
                    <label className="text-[11px] font-bold text-slate-300 block mb-1">Portal API Password</label>
                    <input
                      type="password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="••••••••"
                      className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs text-white"
                    />
                  </div>

                  <div>
                    <label className="text-[11px] font-bold text-slate-300 block mb-1">From City / Place</label>
                    <input
                      type="text"
                      value={fromPlace}
                      onChange={(e) => setFromPlace(e.target.value)}
                      placeholder="e.g. Delhi"
                      className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs text-white"
                    />
                  </div>

                  <div>
                    <label className="text-[11px] font-bold text-slate-300 block mb-1">From Pincode</label>
                    <input
                      type="text"
                      value={fromPincode}
                      onChange={(e) => setFromPincode(e.target.value)}
                      placeholder="e.g. 110006"
                      className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs text-white"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between pt-1">
                  <label className="flex items-center space-x-2 text-xs text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={isDefaultProfile}
                      onChange={(e) => setIsDefaultProfile(e.target.checked)}
                      className="w-4 h-4 rounded text-amber-500 focus:ring-amber-500"
                    />
                    <span>Set as Default Company Profile</span>
                  </label>

                  <button
                    type="submit"
                    disabled={isSavingProfile}
                    className="px-5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black transition flex items-center space-x-1.5"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>{isSavingProfile ? 'Saving...' : 'Save Profile'}</span>
                  </button>
                </div>

                {profileSaveSuccess && (
                  <div className="p-2.5 bg-emerald-950/80 border border-emerald-500/50 rounded-xl text-emerald-200 text-xs font-bold flex items-center space-x-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                    <span>{profileSaveSuccess}</span>
                  </div>
                )}
              </form>
            </div>
          )}

          {/* ========================================================================= */}
          {/* UNIVERSAL FEEDBACK: Validation / Generation Result Display               */}
          {/* ========================================================================= */}
          {validationResult && (
            <div
              className={`p-3.5 rounded-2xl border text-xs space-y-2 animate-fadeIn ${
                validationResult.valid
                  ? 'bg-emerald-950/60 border-emerald-500/50 text-emerald-200'
                  : 'bg-red-950/60 border-red-500/50 text-red-200'
              }`}
            >
              <div className="flex items-center space-x-2 font-bold">
                {validationResult.valid ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-red-400 shrink-0" />
                )}
                <span>{validationResult.message}</span>
              </div>

              {validationResult.errors && validationResult.errors.length > 0 && (
                <ul className="list-disc pl-5 space-y-1 text-[11px] text-red-300">
                  {validationResult.errors.map((err: any, i: number) => (
                    <li key={i}>
                      <strong>{err.field || 'Field'}:</strong> {err.message}
                      {err.fix && <span className="text-amber-300 ml-1">({err.fix})</span>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {generalError && (
            <div className="p-3 bg-red-950/80 border border-red-500/60 rounded-2xl text-red-200 text-xs flex items-center space-x-2 animate-fadeIn">
              <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
              <span>{generalError}</span>
            </div>
          )}

          {/* SUCCESS BANNER: Generated E-Way Bill & Official PDF Action */}
          {generatedEwb && generatedEwb.ewaybill_no && (
            <div className="p-4 bg-gradient-to-r from-emerald-950/90 via-slate-900 to-emerald-950/90 border-2 border-emerald-400/80 rounded-2xl text-xs space-y-3 shadow-xl animate-fadeIn">
              <div className="flex items-center justify-between">
                <div className="flex items-center space-x-2">
                  <CheckCircle2 className="w-5 h-5 text-emerald-400" />
                  <span className="font-black text-sm text-white">Official E-Way Bill Ready!</span>
                </div>
                <span className="px-2 py-0.5 rounded-full bg-emerald-500 text-slate-950 font-black text-[10px] uppercase">
                  Verified Active
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 bg-slate-950/80 p-3 rounded-xl border border-slate-800">
                <div>
                  <span className="text-slate-400 text-[10px] block">E-Way Bill Number:</span>
                  <span className="font-mono font-black text-emerald-300 text-sm tracking-wider select-all">
                    {generatedEwb.ewaybill_no}
                  </span>
                </div>
                <div>
                  <span className="text-slate-400 text-[10px] block">Generated Date:</span>
                  <span className="text-white font-bold">{generatedEwb.ewaybill_date || 'Today'}</span>
                </div>
                <div>
                  <span className="text-slate-400 text-[10px] block">Valid Until:</span>
                  <span className="text-amber-300 font-bold">{generatedEwb.valid_upto || 'Calculated by NIC'}</span>
                </div>
              </div>

              <div className="flex items-center justify-between pt-1">
                <span className="text-[11px] text-slate-300">{generatedEwb.message}</span>

                <button
                  type="button"
                  disabled={isDownloadingPdf}
                  onClick={handleDownloadOfficialPdf}
                  className="px-4 py-2 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black rounded-xl text-xs transition shadow flex items-center space-x-1.5 cursor-pointer"
                >
                  <FileDown className="w-4 h-4" />
                  <span>{isDownloadingPdf ? 'Fetching PDF...' : '📥 Download Official PDF'}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

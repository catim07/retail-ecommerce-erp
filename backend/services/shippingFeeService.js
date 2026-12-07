import mongoose from 'mongoose';
import { geocodeAddress, calculateHaversineDistance } from '../utils/geocoder.js';

const parseBranchId = (id) => {
  if (!id) return null;
  const raw = String(id).trim();
  if (raw === 'HCM01' || raw === '1') return new mongoose.Types.ObjectId('000000000000000000000001');
  if (raw === '2') return new mongoose.Types.ObjectId('000000000000000000000002');
  if (raw === '3') return new mongoose.Types.ObjectId('000000000000000000000003');
  if (raw === '4') return new mongoose.Types.ObjectId('000000000000000000000004');
  if (mongoose.Types.ObjectId.isValid(raw)) return new mongoose.Types.ObjectId(raw);
  return null;
};

const findBranchSafe = async (Branch, branchId) => {
  if (!branchId) return null;
  const parsed = parseBranchId(branchId);
  if (parsed) {
    const found = await Branch.findById(parsed).lean();
    if (found) return found;
  }
  return Branch.findOne({ code: String(branchId).trim() }).lean();
};

export async function calculateShippingDetails(branchId, addressString, subtotal = 0) {
  const AdminSetting = mongoose.models.AdminSetting || mongoose.model('AdminSetting');
  const Branch = mongoose.models.Branch || mongoose.model('Branch');

  // Load settings
  const settingsDocs = await AdminSetting.find({
    key: { $in: ['default_shipping_fee', 'free_shipping_threshold', 'shipping_fee_per_km', 'shipping_fee_min', 'shipping_fee_max'] }
  }).lean();

  const settings = {};
  settingsDocs.forEach(s => { settings[s.key] = s.value; });

  const defaultFee = Number(settings.default_shipping_fee ?? 30000);
  const freeThreshold = Number(settings.free_shipping_threshold ?? 0);
  const feePerKm = Number(settings.shipping_fee_per_km ?? 5000);
  const feeMin = Number(settings.shipping_fee_min ?? 15000);
  const feeMax = Number(settings.shipping_fee_max ?? 100000);

  // Get branch coordinates safely without CastError on legacy IDs
  let branchCoords = null;
  if (branchId) {
    const branch = await findBranchSafe(Branch, branchId);
    if (branch) {
      branchCoords = branch.coordinates || null;
    }
  }

  // Get customer coordinates
  let customerCoords = null;
  if (addressString) {
    customerCoords = await geocodeAddress(addressString);
  }

  // Compute distance
  let distance = 0;
  let baseFee = defaultFee;
  let calculationMethod = 'default_fallback';

  if (branchCoords?.lat && branchCoords?.lng && customerCoords?.lat && customerCoords?.lng) {
    distance = calculateHaversineDistance(branchCoords.lat, branchCoords.lng, customerCoords.lat, customerCoords.lng);
    const calculatedFee = distance * feePerKm;
    baseFee = Math.max(feeMin, Math.min(feeMax, calculatedFee));
    // Round to nearest 1,000 VND
    baseFee = Math.round(baseFee / 1000) * 1000;
    calculationMethod = 'distance_based';
  }

  const rules = { defaultFee, feePerKm, feeMin, feeMax, freeThreshold };

  // Check free shipping threshold
  if (freeThreshold > 0 && subtotal >= freeThreshold) {
    return {
      shipping_fee: 0,
      base_shipping_fee: baseFee,
      free_shipping_applied: true,
      distance_km: distance,
      branch_coordinates: branchCoords,
      customer_coordinates: customerCoords,
      calculation_method: 'free_shipping_threshold_met',
      rules
    };
  }

  return {
    shipping_fee: baseFee,
    base_shipping_fee: baseFee,
    free_shipping_applied: false,
    distance_km: distance,
    branch_coordinates: branchCoords,
    customer_coordinates: customerCoords,
    calculation_method: calculationMethod,
    rules
  };
}

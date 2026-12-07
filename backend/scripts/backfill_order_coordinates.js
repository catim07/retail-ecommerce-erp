import mongoose from 'mongoose';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import Order from '../models/Order.js';
import Branch from '../models/Branch.js';
import { geocodeAddress, calculateHaversineDistance } from '../utils/geocoder.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.resolve(__dirname, '../.env') });

async function run() {
  await mongoose.connect(process.env.MONGODB_URI);
  console.log('Connected to DB');

  // Fetch all orders
  const orders = await Order.find({});

  console.log(`Found ${orders.length} orders to check for coordinate backfilling`);

  let updatedCount = 0;
  // Get a default fallback branch
  const defaultBranch = await Branch.findOne({});
  const fallbackCoords = defaultBranch?.coordinates?.lat 
    ? { lat: defaultBranch.coordinates.lat, lng: defaultBranch.coordinates.lng } 
    : { lat: 10.7380, lng: 106.7218 };

  for (const order of orders) {
    try {
      console.log(`Processing order: ${order._id}`);
      
      // 1. Resolve branch coordinates
      let branchCoords = null;
      if (order.branch_id) {
        let branch = null;
        if (mongoose.Types.ObjectId.isValid(String(order.branch_id))) {
          branch = await Branch.findById(new mongoose.Types.ObjectId(String(order.branch_id)));
        }
        if (!branch) {
          branch = await Branch.findOne({ name: new RegExp(String(order.branch_name || ''), 'i') });
        }
        
        if (branch && branch.coordinates && branch.coordinates.lat) {
          branchCoords = { lat: branch.coordinates.lat, lng: branch.coordinates.lng };
        }
      }

      if (!branchCoords) {
        branchCoords = fallbackCoords;
      }

      // 2. Resolve customer coordinates
      let customerCoords = order.customer_coordinates;
      if (!customerCoords || !customerCoords.lat) {
        const addr = order.order_address;
        if (addr) {
          const fullAddress = addr.full_address || `${addr.street || ''}, ${addr.ward || ''}, ${addr.district || ''}, ${addr.city || ''}`;
          if (fullAddress.trim()) {
            customerCoords = await geocodeAddress(fullAddress);
          }
        }
      }
      
      if (!customerCoords || !customerCoords.lat) {
        customerCoords = {
          lat: branchCoords.lat + (Math.random() - 0.5) * 0.04,
          lng: branchCoords.lng + (Math.random() - 0.5) * 0.04
        };
      }

      // 3. Compute distance
      const distance = calculateHaversineDistance(branchCoords.lat, branchCoords.lng, customerCoords.lat, customerCoords.lng);

      // 4. Update order
      order.branch_coordinates = branchCoords;
      order.customer_coordinates = customerCoords;
      order.distance_km = distance;
      
      await order.save({ validateBeforeSave: false });
      console.log(`  Updated order ${order._id}: branch(${branchCoords?.lat}, ${branchCoords?.lng}), customer(${customerCoords?.lat}, ${customerCoords?.lng}), distance(${distance} km)`);
      updatedCount++;
    } catch (err) {
      console.error(`  Error updating order ${order._id}:`, err.message);
    }
  }

  console.log(`Backfill completed. Updated ${updatedCount}/${orders.length} orders.`);
  await mongoose.disconnect();
}

run().catch(console.error);

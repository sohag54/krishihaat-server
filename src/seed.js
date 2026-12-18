import "dotenv/config";
import crypto from "node:crypto";
import mongoose from "mongoose";
import { connectDB } from "./config/db.js";
import User from "./modules/user/user.model.js";
import Crop from "./modules/crop/crop.model.js";
import Batch from "./modules/batch/batch.model.js";
import Order from "./modules/order/order.model.js";
import Payment from "./modules/payment/payment.model.js";

function hashBetterAuthPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto
    .scryptSync(password.normalize("NFKC"), salt, 64, {
      N: 16384,
      r: 16,
      p: 1,
      maxmem: 128 * 16384 * 16 * 2,
    })
    .toString("hex");
  return `${salt}:${derived}`;
}

export function buildSeedDataset({
  adminEmail = process.env.SEED_ADMIN_EMAIL?.trim() || "admin@krishihaat.demo",
  now = Date.now(),
} = {}) {
  const futureDays = (days) => new Date(now + days * 24 * 60 * 60 * 1000);
  const pastDays = (days) => new Date(now - days * 24 * 60 * 60 * 1000);

  const users = [
    {
      name: "KrishiHaat Platform Admin",
      email: adminEmail.toLowerCase(),
      role: "admin",
      isVerified: true,
      district: "Dhaka",
      phone: "01700000001",
      address: "Dhaka HQ",
      farmName: "",
      emailVerified: true,
    },
    {
      name: "Rahim Uddin",
      email: "operator1@krishihaat.demo",
      role: "operator",
      isVerified: true,
      district: "Rajshahi",
      phone: "01700000002",
      address: "Charghat, Rajshahi",
      farmName: "Barind Agro Cooperative",
      emailVerified: true,
    },
    {
      name: "Karim Mia",
      email: "operator2@krishihaat.demo",
      role: "operator",
      isVerified: true,
      district: "Sylhet",
      phone: "01700000003",
      address: "Golapganj, Sylhet",
      farmName: "Sylhet Valley Growers",
      emailVerified: true,
    },
    {
      name: "Jamal Hossain",
      email: "operator.pending@krishihaat.demo",
      role: "operator",
      isVerified: false,
      district: "Khulna",
      phone: "01700000004",
      address: "Dacope, Khulna",
      farmName: "Sundarban Collective",
      emailVerified: true,
    },
    {
      name: "Nadia Rahman",
      email: "buyer@krishihaat.demo",
      role: "user",
      isVerified: false,
      district: "Dhaka",
      phone: "01700000005",
      address: "Dhanmondi 27, Dhaka",
      farmName: "",
      emailVerified: true,
    },
    {
      name: "Tanvir Ahmed",
      email: "buyer2@krishihaat.demo",
      role: "user",
      isVerified: false,
      district: "Chattogram",
      phone: "01700000006",
      address: "Nasirabad, Chattogram",
      farmName: "",
      emailVerified: true,
    },
  ];

  const crops = [
    {
      name: "Himsagar Mango",
      category: "Fruit",
      image: "https://images.unsplash.com/photo-1553279768-865429fa0078?w=800&q=80",
      season: "May to July",
      description: "Sweet, fiberless Rajshahi Himsagar mangoes ripened naturally on the tree.",
      isActive: true,
    },
    {
      name: "Amrapali Mango",
      category: "Fruit",
      image: "https://images.unsplash.com/photo-1601493700631-2b16ec4b4716?w=800&q=80",
      season: "June to August",
      description: "Rich, deep-orange Amrapali mangoes from Naogaon orchards.",
      isActive: true,
    },
    {
      name: "Dinajpur Lichu",
      category: "Fruit",
      image: "https://images.unsplash.com/photo-1590005354167-6da97870c757?w=800&q=80",
      season: "May to June",
      description: "Juicy Bedana and Bombai lychees handpicked at dawn in Dinajpur.",
      isActive: true,
    },
    {
      name: "Chinigura Aromatic Rice",
      category: "Rice & Grain",
      image: "https://images.unsplash.com/photo-1586201375761-83865001e31c?w=800&q=80",
      season: "November to January",
      description: "Traditional small-grain aromatic rice ideal for polao and biryani.",
      isActive: true,
    },
    {
      name: "Katari Bhog Rice",
      category: "Rice & Grain",
      image: "https://images.unsplash.com/photo-1536304993881-ff6e9eefa2a6?w=800&q=80",
      season: "December to February",
      description: "Aged Dinajpur Katari Bhog rice milled in small cooperative batches.",
      isActive: true,
    },
    {
      name: "Sundarbans Wild Honey",
      category: "Honey & Dairy",
      image: "https://images.unsplash.com/photo-1587049352846-4a222e784d38?w=800&q=80",
      season: "March to June",
      description: "Raw, unfiltered Sundarbans mangrove flower honey harvested by licensed mouals.",
      isActive: true,
    },
    {
      name: "Padma Hilsa",
      category: "Fish",
      image: "https://images.unsplash.com/photo-1534943441045-1009d7cb0bb9?w=800&q=80",
      season: "August to October",
      description: "Freshly caught Chandpur river Hilsa packed in insulated ice boxes.",
      isActive: true,
    },
    {
      name: "Bogra Red Chili",
      category: "Spice",
      image: "https://images.unsplash.com/photo-1583119022894-919a68a3d0e3?w=800&q=80",
      season: "February to April",
      description: "Sun-dried Bogura red chilies with vibrant color and natural heat.",
      isActive: true,
    },
    {
      name: "Bogura Green Brinjal",
      category: "Vegetable",
      image: "https://images.unsplash.com/photo-1615484477778-ca3b77940c25?w=800&q=80",
      season: "Year-round",
      description: "Tender, pesticide-monitored green brinjal harvested from Bogura farms.",
      isActive: true,
    },
  ];

  // 11 batches: 6 open in-stock, 1 open sold-out, 2 dispatched, 2 delivered
  const batches = [
    {
      cropName: "Himsagar Mango",
      title: "Rajshahi Himsagar Mango — First Tree Harvest",
      description: "Carbide-free Himsagar mangoes sorted and cushioned in ventilated cartons.",
      image: "https://images.unsplash.com/photo-1553279768-865429fa0078?w=800&q=80",
      district: "Rajshahi",
      harvestDate: futureDays(12),
      totalKg: 300,
      availableKg: 260,
      pricePerKg: 140,
      minOrderKg: 5,
      deliveryCharge: 80,
      status: "open",
      operatorEmail: "operator1@krishihaat.demo",
    },
    {
      cropName: "Amrapali Mango",
      title: "Naogaon Amrapali Mango — Cooperative Batch",
      description: "Sweet late-season Amrapali mangoes packed straight from orchard shade.",
      image: "https://images.unsplash.com/photo-1601493700631-2b16ec4b4716?w=800&q=80",
      district: "Naogaon",
      harvestDate: futureDays(18),
      totalKg: 250,
      availableKg: 250,
      pricePerKg: 125,
      minOrderKg: 5,
      deliveryCharge: 80,
      status: "open",
      operatorEmail: "operator1@krishihaat.demo",
    },
    {
      cropName: "Dinajpur Lichu",
      title: "Dinajpur Bedana Lichu — Morning Pick",
      description: "Bunch-packed juicy Bedana lychees dispatched same afternoon.",
      image: "https://images.unsplash.com/photo-1590005354167-6da97870c757?w=800&q=80",
      district: "Dinajpur",
      harvestDate: futureDays(9),
      totalKg: 150,
      availableKg: 150,
      pricePerKg: 220,
      minOrderKg: 3,
      deliveryCharge: 100,
      status: "open",
      operatorEmail: "operator1@krishihaat.demo",
    },
    {
      cropName: "Chinigura Aromatic Rice",
      title: "Sylhet Chinigura Aromatic Rice — New Mill",
      description: "Single-origin aromatic Chinigura rice sealed in food-grade 5 kg bags.",
      image: "https://images.unsplash.com/photo-1586201375761-83865001e31c?w=800&q=80",
      district: "Sylhet",
      harvestDate: futureDays(15),
      totalKg: 400,
      availableKg: 390,
      pricePerKg: 155,
      minOrderKg: 5,
      deliveryCharge: 90,
      status: "open",
      operatorEmail: "operator2@krishihaat.demo",
    },
    {
      cropName: "Sundarbans Wild Honey",
      title: "Sundarbans Khalisha Honey — Raw Jar Batch",
      description: "Moisture-tested raw wildflower honey bottled without heating or sugar.",
      image: "https://images.unsplash.com/photo-1587049352846-4a222e784d38?w=800&q=80",
      district: "Satkhira",
      harvestDate: futureDays(10),
      totalKg: 120,
      availableKg: 120,
      pricePerKg: 850,
      minOrderKg: 1,
      deliveryCharge: 100,
      status: "open",
      operatorEmail: "operator2@krishihaat.demo",
    },
    {
      cropName: "Bogra Red Chili",
      title: "Bogura Sun-Dried Red Chili — Whole Pods",
      description: "Crisp sun-dried red chilies cleaned and packed in moisture-proof pouches.",
      image: "https://images.unsplash.com/photo-1583119022894-919a68a3d0e3?w=800&q=80",
      district: "Bogura",
      harvestDate: futureDays(14),
      totalKg: 180,
      availableKg: 180,
      pricePerKg: 320,
      minOrderKg: 2,
      deliveryCharge: 70,
      status: "open",
      operatorEmail: "operator2@krishihaat.demo",
    },
    {
      cropName: "Padma Hilsa",
      title: "Chandpur Padma Hilsa — Pre-Order Sold Out Batch",
      description: "1 kg+ grade silver Hilsa chilled in crushed ice immediately after catch.",
      image: "https://images.unsplash.com/photo-1534943441045-1009d7cb0bb9?w=800&q=80",
      district: "Chandpur",
      harvestDate: futureDays(7),
      totalKg: 80,
      availableKg: 0,
      pricePerKg: 1450,
      minOrderKg: 2,
      deliveryCharge: 150,
      status: "open",
      operatorEmail: "operator2@krishihaat.demo",
    },
    {
      cropName: "Katari Bhog Rice",
      title: "Dinajpur Katari Bhog — Dispatched Lot",
      description: "Aromatic Katari Bhog rice currently in transit to Dhaka hub.",
      image: "https://images.unsplash.com/photo-1536304993881-ff6e9eefa2a6?w=800&q=80",
      district: "Dinajpur",
      harvestDate: pastDays(2),
      totalKg: 200,
      availableKg: 185,
      pricePerKg: 135,
      minOrderKg: 5,
      deliveryCharge: 80,
      status: "dispatched",
      operatorEmail: "operator1@krishihaat.demo",
    },
    {
      cropName: "Bogura Green Brinjal",
      title: "Bogura Green Brinjal — Dispatched Morning Lot",
      description: "Freshly harvested green brinjal crated for morning delivery.",
      image: "https://images.unsplash.com/photo-1615484477778-ca3b77940c25?w=800&q=80",
      district: "Bogura",
      harvestDate: pastDays(1),
      totalKg: 100,
      availableKg: 90,
      pricePerKg: 65,
      minOrderKg: 5,
      deliveryCharge: 60,
      status: "dispatched",
      operatorEmail: "operator2@krishihaat.demo",
    },
    {
      cropName: "Himsagar Mango",
      title: "Rajshahi Himsagar Mango — Delivered Early Lot",
      description: "Completed early-harvest Himsagar mango batch.",
      image: "https://images.unsplash.com/photo-1553279768-865429fa0078?w=800&q=80",
      district: "Rajshahi",
      harvestDate: pastDays(10),
      totalKg: 100,
      availableKg: 85,
      pricePerKg: 135,
      minOrderKg: 5,
      deliveryCharge: 80,
      status: "delivered",
      operatorEmail: "operator1@krishihaat.demo",
    },
    {
      cropName: "Chinigura Aromatic Rice",
      title: "Sylhet Chinigura Rice — Delivered Winter Lot",
      description: "Completed winter Chinigura rice harvest batch.",
      image: "https://images.unsplash.com/photo-1586201375761-83865001e31c?w=800&q=80",
      district: "Sylhet",
      harvestDate: pastDays(14),
      totalKg: 120,
      availableKg: 110,
      pricePerKg: 150,
      minOrderKg: 5,
      deliveryCharge: 90,
      status: "delivered",
      operatorEmail: "operator2@krishihaat.demo",
    },
  ];

  // Orders & matching VALID payments (quantities match batch totalKg - availableKg!)
  const orders = [
    {
      tranId: "KH-DEMO-1001",
      batchTitle: "Rajshahi Himsagar Mango — First Tree Harvest",
      buyerEmail: "buyer@krishihaat.demo",
      quantityKg: 40,
      status: "confirmed",
      paymentStatus: "paid",
      cardType: "bKash-MobileBanking",
      review: null,
    },
    {
      tranId: "KH-DEMO-1002",
      batchTitle: "Sylhet Chinigura Aromatic Rice — New Mill",
      buyerEmail: "buyer@krishihaat.demo",
      quantityKg: 10,
      status: "confirmed",
      paymentStatus: "paid",
      cardType: "Nagad",
      review: null,
    },
    {
      tranId: "KH-DEMO-1003",
      batchTitle: "Chandpur Padma Hilsa — Pre-Order Sold Out Batch",
      buyerEmail: "buyer2@krishihaat.demo",
      quantityKg: 80,
      status: "confirmed",
      paymentStatus: "paid",
      cardType: "VISA-Dutch Bangla",
      review: null,
    },
    {
      tranId: "KH-DEMO-1004",
      batchTitle: "Dinajpur Katari Bhog — Dispatched Lot",
      buyerEmail: "buyer@krishihaat.demo",
      quantityKg: 15,
      status: "dispatched",
      paymentStatus: "paid",
      cardType: "bKash-MobileBanking",
      review: null,
    },
    {
      tranId: "KH-DEMO-1005",
      batchTitle: "Bogura Green Brinjal — Dispatched Morning Lot",
      buyerEmail: "buyer2@krishihaat.demo",
      quantityKg: 10,
      status: "dispatched",
      paymentStatus: "paid",
      cardType: "Nagad",
      review: null,
    },
    {
      tranId: "KH-DEMO-1006",
      batchTitle: "Rajshahi Himsagar Mango — Delivered Early Lot",
      buyerEmail: "buyer@krishihaat.demo",
      quantityKg: 15,
      status: "delivered",
      paymentStatus: "paid",
      cardType: "bKash-MobileBanking",
      review: {
        rating: 5,
        comment: "Naturally sweet mangoes, zero bruising and delivered right on time.",
        createdAt: pastDays(6),
      },
    },
    {
      tranId: "KH-DEMO-1007",
      batchTitle: "Sylhet Chinigura Rice — Delivered Winter Lot",
      buyerEmail: "buyer2@krishihaat.demo",
      quantityKg: 10,
      status: "delivered",
      paymentStatus: "paid",
      cardType: "VISA-Dutch Bangla",
      review: {
        rating: 5,
        comment: "Strong natural aroma and clean sealed packaging from Sylhet Valley Growers.",
        createdAt: pastDays(8),
      },
    },
  ];

  return { users, crops, batches, orders };
}

export async function seedDatabase({
  dataset = buildSeedDataset(),
  seedDefaultPassword = process.env.SEED_DEFAULT_PASSWORD?.trim() || "",
  models = { User, Crop, Batch, Order, Payment },
  accountCollection = mongoose.connection?.db?.collection("account") || null,
} = {}) {
  const summary = {
    usersCreated: 0,
    accountsCreated: 0,
    cropsCreated: 0,
    batchesCreated: 0,
    ordersCreated: 0,
    paymentsCreated: 0,
  };

  // 1. Seed Users (idempotent by unique email; never overwrite existing real users)
  const userByEmail = new Map();
  for (const u of dataset.users) {
    let doc = await models.User.findOne({ email: u.email }).lean();
    if (!doc) {
      doc = (await models.User.create(u)).toObject();
      summary.usersCreated += 1;
    }
    userByEmail.set(u.email, doc);

    if (seedDefaultPassword && accountCollection) {
      const existingAccount = await accountCollection.findOne({
        userId: doc._id,
        providerId: "credential",
      });
      if (!existingAccount) {
        await accountCollection.insertOne({
          accountId: String(doc._id),
          providerId: "credential",
          userId: doc._id,
          password: hashBetterAuthPassword(seedDefaultPassword),
          createdAt: new Date(),
          updatedAt: new Date(),
        });
        summary.accountsCreated += 1;
      }
    }
  }

  // 2. Seed Crops (idempotent by unique name)
  const cropByName = new Map();
  for (const c of dataset.crops) {
    let doc = await models.Crop.findOne({ name: c.name }).lean();
    if (!doc) {
      doc = (await models.Crop.create(c)).toObject();
      summary.cropsCreated += 1;
    }
    cropByName.set(c.name, doc);
  }

  // 3. Seed Batches (idempotent by operatorEmail + title)
  const batchByTitle = new Map();
  for (const b of dataset.batches) {
    const crop = cropByName.get(b.cropName);
    const operator = userByEmail.get(b.operatorEmail);
    if (!crop || !operator) {
      throw new Error(`Missing crop or operator for seeded batch "${b.title}"`);
    }

    let doc = await models.Batch.findOne({
      operatorEmail: operator.email,
      title: b.title,
    }).lean();
    if (!doc) {
      doc = (
        await models.Batch.create({
          cropId: crop._id,
          cropName: crop.name,
          category: crop.category,
          title: b.title,
          description: b.description,
          image: b.image,
          district: b.district,
          harvestDate: b.harvestDate,
          totalKg: b.totalKg,
          availableKg: b.availableKg,
          pricePerKg: b.pricePerKg,
          minOrderKg: b.minOrderKg,
          deliveryCharge: b.deliveryCharge,
          status: b.status,
          operatorName: operator.name,
          operatorEmail: operator.email,
          farmName: operator.farmName || operator.name,
        })
      ).toObject();
      summary.batchesCreated += 1;
    }
    batchByTitle.set(b.title, doc);
  }

  // 4. Seed Paid Orders & Matching VALID Payments (idempotent by unique tranId)
  for (const o of dataset.orders) {
    const batch = batchByTitle.get(o.batchTitle);
    const buyer = userByEmail.get(o.buyerEmail);
    if (!batch || !buyer) {
      throw new Error(`Missing batch or buyer for seeded order "${o.tranId}"`);
    }

    // Enforce business rule: reviews only on delivered orders
    const safeReview = o.status === "delivered" ? o.review : null;
    const totalAmount = o.quantityKg * batch.pricePerKg + batch.deliveryCharge;

    let orderDoc = await models.Order.findOne({ tranId: o.tranId }).lean();
    if (!orderDoc) {
      orderDoc = (
        await models.Order.create({
          batchId: batch._id,
          batchTitle: batch.title,
          cropName: batch.cropName,
          image: batch.image,
          harvestDate: batch.harvestDate,
          operatorEmail: batch.operatorEmail,
          farmName: batch.farmName,
          buyerName: buyer.name,
          buyerEmail: buyer.email,
          buyerPhone: buyer.phone || "01700000000",
          deliveryAddress: buyer.address || "Dhaka",
          deliveryDistrict: buyer.district || "Dhaka",
          quantityKg: o.quantityKg,
          pricePerKg: batch.pricePerKg,
          deliveryCharge: batch.deliveryCharge,
          totalAmount,
          status: o.status,
          paymentStatus: o.paymentStatus,
          tranId: o.tranId,
          review: safeReview,
        })
      ).toObject();
      summary.ordersCreated += 1;
    }

    const existingPayment = await models.Payment.findOne({ tranId: o.tranId }).lean();
    if (!existingPayment) {
      await models.Payment.create({
        orderId: orderDoc._id,
        batchId: batch._id,
        tranId: o.tranId,
        valId: `VAL-${o.tranId}`,
        amount: orderDoc.totalAmount,
        currency: "BDT",
        status: "VALID",
        cardType: o.cardType,
        buyerEmail: orderDoc.buyerEmail,
        operatorEmail: orderDoc.operatorEmail,
        cropName: orderDoc.cropName,
      });
      summary.paymentsCreated += 1;
    }
  }

  return summary;
}

const isMain =
  process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/").split("/").pop());

if (isMain && process.env.NODE_ENV !== "test") {
  try {
    const conn = await connectDB();
    if (!conn) {
      console.error("[SEED] Cannot run seed without MONGODB_URI.");
      process.exit(1);
    }
    const summary = await seedDatabase();
    console.log("[SEED] Completed idempotent seed:", summary);
    await mongoose.disconnect();
    process.exit(0);
  } catch (err) {
    console.error("[SEED] Failed:", err.message);
    process.exit(1);
  }
}

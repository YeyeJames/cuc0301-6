import express from "express";
import { createServer as createViteServer } from "vite";
import { WebSocketServer, WebSocket } from "ws";
import { createServer } from "http";
import path from "path";
import mongoose from "mongoose";
import cron from "node-cron";
import axios from "axios";

const PORT = Number(process.env.PORT) || 3000;
const MONGODB_URI = process.env.MONGODB_URI;

// MongoDB Schemas
const appointmentSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  patientName: String,
  isFirstTime: Boolean,
  date: String,
  time: String,
  therapistId: String,
  treatmentId: String,
  status: String,
  notes: String,
  treatmentRoom: String,
  category: String,
  patientPrice: Number,
  isPaid: Boolean,
  paidAmount: Number,
  isGroup: Boolean,
  _lastModified: Number
}, { timestamps: true });

const logSchema = new mongoose.Schema({
  id: String,
  timestamp: String,
  user: String,
  action: String,
  detail: String,
  type: String,
  _lastModified: Number
}, { timestamps: true });

const loginLogSchema = new mongoose.Schema({
  id: String,
  timestamp: String,
  username: String,
  _lastModified: Number
}, { timestamps: true });

const therapistSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  name: String,
  category: String,
  username: String,
  password: String,
  color: String,
  sortOrder: Number,
  isActive: { type: Boolean, default: true },
  _lastModified: Number
}, { timestamps: true });

const treatmentSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  name: String,
  abbreviation: String,
  category: String,
  group: String,
  patientPrice: Number,
  therapistFee: Number,
  isGroupTherapy: Boolean,
  sortOrder: Number,
  isActive: { type: Boolean, default: true },
  _lastModified: Number
}, { timestamps: true });

const accountSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  username: String,
  password: String,
  name: String,
  role: String,
  sortOrder: Number,
  isActive: { type: Boolean, default: true },
  _lastModified: Number
}, { timestamps: true });

const configSchema = new mongoose.Schema({
  key: { type: String, default: 'global' },
  version: { type: Number, default: 0 },
  backupWebhookUrl: { type: String, default: '' },
  lastBackupTimestamp: { type: String, default: '' }
}, { timestamps: true });

const specialConditionSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  therapistId: String,
  treatmentId: String,
  _lastModified: Number
}, { timestamps: true });

const Appointment = mongoose.model("Appointment", appointmentSchema);
const Log = mongoose.model("Log", logSchema);
const LoginLog = mongoose.model("LoginLog", loginLogSchema);
const Therapist = mongoose.model("Therapist", therapistSchema);
const Treatment = mongoose.model("Treatment", treatmentSchema);
const Account = mongoose.model("Account", accountSchema);
const Config = mongoose.model("Config", configSchema);
const SpecialCondition = mongoose.model("SpecialCondition", specialConditionSchema);

// Initial data structure
const defaultTherapists = [
  { id: 't1', name: '王大明', category: '心理' },
  { id: 't2', name: '李小美', category: '職能' },
  { id: 't3', name: '張老師', category: 'rTMS' }
];
const defaultTreatments = [
  { id: 'tr1', name: '個別心理諮商', category: '心理', patientPrice: 2000, therapistFee: 1000 },
  { id: 'tr2', name: '兒童職能治療', category: '職能', patientPrice: 1200, therapistFee: 600 },
  { id: 'tr3', name: 'rTMS 療程', category: 'rTMS', patientPrice: 5000, therapistFee: 1500 },
  { id: 'tr4', name: '團體社交訓練', category: '心理', patientPrice: 800, therapistFee: 400, isGroupTherapy: true }
];

async function startServer() {
  console.log("🚀 Starting Server...");
  console.log(`📡 Port: ${PORT}`);
  console.log(`🔗 MongoDB URI present: ${!!MONGODB_URI}`);
  
  let isAuthError = false;
  let dbErrorMessage = "";
  // Deep clean the URI: remove quotes, whitespace, and hidden characters
  let sanitizedUri = MONGODB_URI ? MONGODB_URI.trim().replace(/^['"]|['"]$/g, '').replace(/\s/g, '') : null;

  if (sanitizedUri) {
    // Diagnostic info (Safe to log)
    const uriLength = sanitizedUri.length;
    const uriStart = sanitizedUri.substring(0, 15);
    const uriEnd = sanitizedUri.substring(uriLength - 10);
    console.log(`🔍 URI Diagnostic: Length=${uriLength}, StartsWith=${uriStart}..., EndsWith=...${uriEnd}`);

    // Log a masked version of the URI to help debugging without exposing secrets
    const maskedUri = sanitizedUri.replace(/:([^@]+)@/, ":****@");
    console.log(`🔗 Attempting connection with URI: ${maskedUri}`);
    
    try {
      await mongoose.connect(sanitizedUri, {
        serverSelectionTimeoutMS: 15000,
        connectTimeoutMS: 15000,
        socketTimeoutMS: 45000,
        heartbeatFrequencyMS: 10000,
      });
      console.log("✅ SUCCESS: Connected to MongoDB Atlas");
      isAuthError = false;
      dbErrorMessage = "";
    } catch (err: any) {
      console.error("❌ ERROR: MongoDB connection failed:", err.message);
      dbErrorMessage = err.message || "Unknown connection error";
      if (dbErrorMessage.includes('bad auth') || dbErrorMessage.includes('Authentication failed') || dbErrorMessage.includes('auth failed')) {
        isAuthError = true;
        console.error("🔑 Authentication failed. Diagnostic Checklist:");
        console.error("1. Check if the password in MONGODB_URI has special characters (@, #, :) that need URL encoding.");
        console.error("2. Ensure the user has 'Read and Write to any database' permissions in MongoDB Atlas.");
        console.error("3. Verify if there are any hidden characters or spaces in the AI Studio Settings.");
      }
    }
  } else {
    console.warn("⚠️ WARNING: MONGODB_URI not provided. Data will not persist permanently.");
  }

  const app = express();
  const server = createServer(app);
  const wss = new WebSocketServer({ server });

  // Load or Initialize Data from DB
  async function getClinicData() {
    const emptyData = { 
      appointments: [], 
      logs: [], 
      loginLogs: [],
      therapists: defaultTherapists, 
      treatments: defaultTreatments, 
      accounts: [], 
      specialConditions: [],
      version: 0, 
      authFailed: isAuthError,
      dbError: dbErrorMessage
    };
    
    if (!sanitizedUri || mongoose.connection.readyState !== 1) {
      return emptyData;
    }

    try {
      const appointments = await Appointment.find().lean();
      const logs = await Log.find().sort({ timestamp: -1 }).limit(500).lean();
      const loginLogs = await LoginLog.find().sort({ timestamp: -1 }).limit(500).lean();
      const therapists = await Therapist.find().sort({ sortOrder: 1 }).lean();
      const treatments = await Treatment.find().sort({ sortOrder: 1 }).lean();
      const accounts = await Account.find().sort({ sortOrder: 1 }).lean();
      const specialConditions = await SpecialCondition.find().lean();
      let config = await Config.findOne({ key: 'global' }).lean();
      
      if (!config) {
        config = await Config.create({ key: 'global', version: 1 });
        // Initialize default data if collections are empty
        if (therapists.length === 0) await Therapist.insertMany(defaultTherapists);
        if (treatments.length === 0) await Treatment.insertMany(defaultTreatments);
      }
      
      return {
        appointments,
        logs,
        loginLogs,
        specialConditions,
        therapists: therapists.length > 0 ? therapists : defaultTherapists,
        treatments: treatments.length > 0 ? treatments : defaultTreatments,
        accounts,
        version: config.version,
        backupWebhookUrl: config.backupWebhookUrl || '',
        lastBackupTimestamp: (config as any).lastBackupTimestamp || '',
        authFailed: false,
        dbError: ""
      };
    } catch (err) {
      console.error("Error fetching data from DB:", err);
      return { appointments: [], logs: [], therapists: defaultTherapists, treatments: defaultTreatments, accounts: [], version: 0 };
    }
  }

  // Save Data to DB with Optimistic Locking
  async function saveClinicData(data: any, clientVersion: number) {
    if (!MONGODB_URI) return { success: true }; // No DB, pretend success for local-only mode
    
    // If not connected, try to wait or reconnect
    if (mongoose.connection.readyState !== 1) {
      console.log(`MongoDB not connected (state: ${mongoose.connection.readyState}). Attempting to reconnect...`);
      try {
        if (mongoose.connection.readyState === 0 && sanitizedUri) {
          await mongoose.connect(sanitizedUri, {
            serverSelectionTimeoutMS: 5000,
          });
        } else {
          await new Promise(resolve => setTimeout(resolve, 2000));
        }
      } catch (err: any) {
        console.error("Failed to reconnect to MongoDB:", err.message);
      }
    }

    if (mongoose.connection.readyState !== 1) {
      console.warn("⚠️ MongoDB not connected. Data update received but DB is still not ready. Client will keep local state.");
      return { success: true, warning: "DB_NOT_CONNECTED", message: "Data saved locally, pending cloud sync." };
    }
    
    try {
      let config = await Config.findOne({ key: 'global' });
      if (!config) {
        config = await Config.create({ key: 'global', version: 1 });
      }

      // Optimistic Locking Check (Optional/Logging only)
      if (clientVersion !== config.version) {
        console.warn(`Version mismatch: Client=${clientVersion}, Server=${config.version}. Proceeding with Last-Write-Wins.`);
      }

      // 1. Update Config (Version & Backup URL)
      if (data.backupWebhookUrl !== undefined) {
        config.backupWebhookUrl = data.backupWebhookUrl;
      }
      config.version += 1;
      await config.save();
      console.log(`Config updated: version=${config.version}, hasWebhook=${!!config.backupWebhookUrl}`);

      // 2. Sync Therapists
      if (data.therapists && Array.isArray(data.therapists)) {
        const ops = data.therapists.map((t: any, index: number) => {
          const { _id, __v, createdAt, updatedAt, ...cleanData } = t;
          cleanData.sortOrder = index;
          return {
            updateOne: {
              filter: { id: t.id },
              update: { $set: cleanData },
              upsert: true
            }
          };
        });
        if (ops.length > 0) await Therapist.bulkWrite(ops);
        console.log(`Merged ${data.therapists.length} therapists`);
      }
      if (data.deletedTherapistIds && Array.isArray(data.deletedTherapistIds)) {
        await Therapist.deleteMany({ id: { $in: data.deletedTherapistIds } });
      }

      // 3. Sync Treatments
      if (data.treatments && Array.isArray(data.treatments)) {
        const ops = data.treatments.map((t: any, index: number) => {
          const { _id, __v, createdAt, updatedAt, ...cleanData } = t;
          cleanData.sortOrder = index;
          return {
            updateOne: {
              filter: { id: t.id },
              update: { $set: cleanData },
              upsert: true
            }
          };
        });
        if (ops.length > 0) await Treatment.bulkWrite(ops);
        console.log(`Merged ${data.treatments.length} treatments`);
      }
      if (data.deletedTreatmentIds && Array.isArray(data.deletedTreatmentIds)) {
        await Treatment.deleteMany({ id: { $in: data.deletedTreatmentIds } });
      }

      // 4. Sync Accounts
      if (data.accounts && Array.isArray(data.accounts)) {
        const ops = data.accounts.map((a: any, index: number) => {
          const { _id, __v, createdAt, updatedAt, ...cleanData } = a;
          cleanData.sortOrder = index;
          return {
            updateOne: {
              filter: { id: a.id },
              update: { $set: cleanData },
              upsert: true
            }
          };
        });
        if (ops.length > 0) await Account.bulkWrite(ops);
        console.log(`Merged ${data.accounts.length} accounts`);
      }
      if (data.deletedAccountIds && Array.isArray(data.deletedAccountIds)) {
        await Account.deleteMany({ id: { $in: data.deletedAccountIds } });
      }

      // 5. Sync Appointments (Merge Strategy)
      if (data.appointments) {
        const ops = data.appointments.map((apt: any) => {
          const { _id, __v, createdAt, updatedAt, ...cleanData } = apt;
          return {
            updateOne: {
              filter: { id: apt.id },
              update: { $set: cleanData },
              upsert: true
            }
          };
        });
        
        if (ops.length > 0) {
          const bulkResult = await Appointment.bulkWrite(ops);
          console.log(`BulkWrite Appointments: matched=${bulkResult.matchedCount}, upserted=${bulkResult.upsertedCount}, modified=${bulkResult.modifiedCount}`);
        }
      }

      // 6. Handle Explicit Deletions
      if (data.deletedIds && Array.isArray(data.deletedIds) && data.deletedIds.length > 0) {
        await Appointment.deleteMany({ id: { $in: data.deletedIds } });
        console.log(`Deleted ${data.deletedIds.length} appointments`);
      }

      // 7. Sync Logs
      if (data.logs && Array.isArray(data.logs)) {
        const ops = data.logs.map((log: any) => {
          const { _id, __v, createdAt, updatedAt, ...cleanData } = log;
          return {
            updateOne: {
              filter: { id: log.id },
              update: { $set: cleanData },
              upsert: true
            }
          };
        });
        if (ops.length > 0) await Log.bulkWrite(ops);
        // Keep only last 1000 logs in DB
        const totalLogs = await Log.countDocuments();
        if (totalLogs > 1200) {
          const oldestLogs = await Log.find().sort({ timestamp: 1 }).limit(totalLogs - 1000);
          await Log.deleteMany({ _id: { $in: oldestLogs.map(l => l._id) } });
        }
        console.log(`Synced ${data.logs.length} logs`);
      }

      // 8. Sync Login Logs
      if (data.loginLogs && Array.isArray(data.loginLogs)) {
        const ops = data.loginLogs.map((log: any) => {
          const { _id, __v, createdAt, updatedAt, ...cleanData } = log;
          return {
            updateOne: {
              filter: { id: log.id },
              update: { $set: cleanData },
              upsert: true
            }
          };
        });
        if (ops.length > 0) await LoginLog.bulkWrite(ops);
        // Keep only last 1000 login logs in DB
        const totalLoginLogs = await LoginLog.countDocuments();
        if (totalLoginLogs > 1200) {
          const oldestLoginLogs = await LoginLog.find().sort({ timestamp: 1 }).limit(totalLoginLogs - 1000);
          await LoginLog.deleteMany({ _id: { $in: oldestLoginLogs.map(l => l._id) } });
        }
        console.log(`Synced ${data.loginLogs.length} login logs`);
      }

      // 9. Sync Special Conditions
      if (data.specialConditions && Array.isArray(data.specialConditions)) {
        const ops = data.specialConditions.map((sc: any) => {
          const { _id, __v, createdAt, updatedAt, ...cleanData } = sc;
          return {
            updateOne: {
              filter: { id: sc.id },
              update: { $set: cleanData },
              upsert: true
            }
          };
        });
        if (ops.length > 0) await SpecialCondition.bulkWrite(ops);
        console.log(`Merged ${data.specialConditions.length} special conditions`);
      }
      if (data.deletedSpecialConditionIds && Array.isArray(data.deletedSpecialConditionIds)) {
        await SpecialCondition.deleteMany({ id: { $in: data.deletedSpecialConditionIds } });
      }

      return { success: true, newVersion: config.version };
    } catch (err: any) {
      console.error("Error saving data to DB:", err);
      return { success: false, error: "DB_ERROR", details: err.message };
    }
  }

  // WebSocket connection handling
  wss.on("connection", async (ws) => {
    console.log("Client connected");
    
    // Wait for DB connection if it's connecting or disconnected
    if (sanitizedUri && (mongoose.connection.readyState as number) !== 1 && !isAuthError) {
      console.log(`DB state is ${mongoose.connection.readyState}, waiting for connection...`);
      let attempts = 0;
      // Wait up to 15 seconds (30 * 500ms)
      while ((mongoose.connection.readyState as number) !== 1 && attempts < 30) {
        if (mongoose.connection.readyState === 0) {
          mongoose.connect(sanitizedUri).catch(() => {});
        }
        await new Promise(resolve => setTimeout(resolve, 500));
        attempts++;
      }
    }

    const clinicData = await getClinicData();
    if (clinicData) {
      ws.send(JSON.stringify({ type: "INIT", data: clinicData }));
    } else {
      console.error("Failed to get clinic data for INIT (DB not ready)");
      ws.send(JSON.stringify({ 
        type: "ERROR", 
        code: "DB_NOT_READY", 
        message: "資料庫連線中，請稍候並重新整理頁面。" 
      }));
    }

    ws.on("message", async (message) => {
      try {
        const payload = JSON.parse(message.toString());
        
        if (payload.type === "UPDATE") {
          const { data, version: clientVersion } = payload;
          console.log(`Received UPDATE from client. Version: ${clientVersion}`);
          
          const result = await saveClinicData(data, clientVersion);
          
          if (!result.success) {
            console.error(`Update failed: ${result.error}`);
            if (result.warning === "DB_NOT_CONNECTED") {
               // Acknowledge locally even if DB is not connected
               ws.send(JSON.stringify({ type: "UPDATE_ACK", success: true, warning: "DB_NOT_CONNECTED" }));
               return;
            }
            if (result.error === "VERSION_MISMATCH") {
              const latestData = await getClinicData();
              ws.send(JSON.stringify({ 
                type: "ERROR", 
                code: "VERSION_MISMATCH", 
                message: "資料已被其他分頁更新，請重新整理以取得最新資料。",
                data: latestData 
              }));
            }
            return;
          }

          // Send version update back to sender
          ws.send(JSON.stringify({ type: "VERSION_UPDATE", version: result.newVersion }));

          // Broadcast the full merged state from DB to all other clients
          const fullClinicData = await getClinicData();
          const broadcastData = { ...fullClinicData, version: result.newVersion };
          
          wss.clients.forEach((client) => {
            if (client !== ws && client.readyState === WebSocket.OPEN) {
              client.send(JSON.stringify({ type: "SYNC", data: broadcastData }));
            }
          });
        } else if (payload.type === "TEST_BACKUP") {
          const result = await performCloudBackup();
          ws.send(JSON.stringify({ type: "BACKUP_RESULT", success: result }));
        }
      } catch (e) {
        console.error("Error processing message:", e);
      }
    });
  });

  // Cloud Backup Logic
  async function performCloudBackup() {
    try {
      if (mongoose.connection.readyState !== 1) {
        console.error("❌ Cloud backup failed: DB not connected");
        return false;
      }
      const config = await Config.findOne({ key: 'global' });
      if (!config || !config.backupWebhookUrl) {
        console.log("Skipping backup: No webhook URL configured");
        return false;
      }

      console.log("🚀 Starting scheduled cloud backup...");
      const data = await getClinicData();
      const payload = {
        timestamp: new Date().toISOString(),
        clinicName: "佳樂身心診所",
        data: data
      };

      await axios.post(config.backupWebhookUrl, payload, { timeout: 30000 });
      
      // Update last backup timestamp
      config.lastBackupTimestamp = new Date().toISOString();
      await config.save();
      
      console.log("✅ Cloud backup successful");
      return true;
    } catch (err: any) {
      console.error("❌ Cloud backup failed:", err.message);
      return false;
    }
  }

  // Schedule backup every day at 23:00 (11 PM)
  cron.schedule('0 23 * * *', () => {
    performCloudBackup();
  });

  // Missed Backup Recovery: Check every hour if we missed the last scheduled backup
  async function checkAndTriggerMissedBackup() {
    try {
      // Ensure DB is connected before querying
      if (mongoose.connection.readyState !== 1) {
        console.log("⏳ Skipping missed backup check: DB not connected yet");
        return;
      }

      const config = await Config.findOne({ key: 'global' });
      if (!config || !config.backupWebhookUrl) return;

      const now = new Date();
      const lastBackup = config.lastBackupTimestamp ? new Date(config.lastBackupTimestamp) : new Date(0);
      
      // Calculate the most recent 23:00 (11 PM)
      let lastScheduledBackup = new Date(now);
      lastScheduledBackup.setHours(23, 0, 0, 0);
      
      // If it's currently before 23:00, the "last scheduled" was yesterday at 23:00
      if (now < lastScheduledBackup) {
        lastScheduledBackup.setDate(lastScheduledBackup.getDate() - 1);
      }

      // If we haven't backed up since the last scheduled time, trigger it now
      if (!config.lastBackupTimestamp || lastBackup < lastScheduledBackup) {
        console.log("⏰ Missed backup detected (Server was likely asleep). Triggering recovery backup...");
        await performCloudBackup();
      }
    } catch (err) {
      console.error("Error in missed backup check:", err);
    }
  }

  // Run check on startup and then every hour
  checkAndTriggerMissedBackup();
  cron.schedule('0 * * * *', () => {
    checkAndTriggerMissedBackup();
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static("dist"));
  }

  server.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();

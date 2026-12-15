import 'dotenv/config';
import http from 'http';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';

import { connectDB } from './config/db.js';
import { initSocketServer } from './sockets/socketServer.js';
import { sanitizeInputs } from './middleware/sanitizeMiddleware.js';
import { notFound, errorHandler } from './middleware/errorMiddleware.js';
import { protect } from './middleware/authMiddleware.js';
import { authorize } from './middleware/roleMiddleware.js';

import authRoutes from './routes/authRoutes.js';
import userRoutes from './routes/userRoutes.js';
import wardRoutes from './routes/wardRoutes.js';
import bedRoutes from './routes/bedRoutes.js';
import patientRoutes from './routes/patientRoutes.js';
import admissionRoutes from './routes/admissionRoutes.js';
import transferRoutes from './routes/transferRoutes.js';
import waitingListRoutes from './routes/waitingListRoutes.js';
import maintenanceRoutes from './routes/maintenanceRoutes.js';
import dashboardRoutes from './routes/dashboardRoutes.js';
import reportRoutes from './routes/reportRoutes.js';
import notificationRoutes from './routes/notificationRoutes.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const createApp = () => {
  const app = express();

  const allowedOrigins = (process.env.CLIENT_URL || 'http://localhost:5173')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  app.set('trust proxy', 1);
  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    })
  );
  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin || allowedOrigins.includes(origin)) {
          callback(null, true);
        } else {
          callback(new Error('Not allowed by CORS'));
        }
      },
      credentials: true,
    })
  );
  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: true, limit: '2mb' }));
  app.use(cookieParser());
  app.use(sanitizeInputs);

  // Serve uploaded patient documents only to authorized clinical/admin staff
  app.get('/api/uploads/:filename', protect, authorize('ADMIN', 'RECEPTIONIST', 'DOCTOR'), (req, res) => {
    const safeName = path.basename(req.params.filename);
    return res.sendFile(path.join(__dirname, 'uploads', safeName));
  });

  app.get('/api/health', (_req, res) => {
    res.status(200).json({
      success: true,
      message: 'HealthGuard HBAMS API is running',
      timestamp: new Date().toISOString(),
    });
  });

  app.use('/api/auth', authRoutes);
  app.use('/api/users', userRoutes);
  app.use('/api/wards', wardRoutes);
  app.use('/api/beds', bedRoutes);
  app.use('/api/patients', patientRoutes);
  app.use('/api/admissions', admissionRoutes);
  app.use('/api/transfers', transferRoutes);
  app.use('/api/waiting-list', waitingListRoutes);
  app.use('/api/maintenance', maintenanceRoutes);
  app.use('/api/dashboard', dashboardRoutes);
  app.use('/api/reports', reportRoutes);
  app.use('/api/notifications', notificationRoutes);

  app.use(notFound);
  app.use(errorHandler);

  return { app, allowedOrigins };
};

const startServer = async () => {
  await connectDB();
  console.log('MongoDB connected successfully');
  const { app, allowedOrigins } = createApp();
  const server = http.createServer(app);
  initSocketServer(server, allowedOrigins);

  const PORT = process.env.PORT || 5000;
  server.listen(PORT, () => {
    console.log(`HealthGuard running on port ${PORT} (${process.env.NODE_ENV || 'development'})`);
  });

  return { app, server };
};

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  startServer().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}

export { createApp, startServer };

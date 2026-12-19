import { ApiError } from '../utils/response.js';

const notFound = (req, _res, next) => {
  next(new ApiError(404, `Route not found: ${req.method} ${req.originalUrl}`));
};

// eslint-disable-next-line no-unused-vars
const errorHandler = (err, _req, res, _next) => {
  let statusCode = err.statusCode || 500;
  let message = err.message || 'Internal Server Error';
  let errors = err.errors || null;

  // Mongoose invalid ObjectId
  if (err.name === 'CastError') {
    statusCode = 400;
    message = `Invalid identifier format for field '${err.path}'.`;
  }

  // Mongoose duplicate key error
  if (err.code === 11000) {
    statusCode = 409;
    const fields = Object.keys(err.keyPattern || err.keyValue || {});
    if (fields.includes('patient') && err.message?.includes('Admissions')) {
      message = 'Patient already has an active admission.';
    } else if (fields.includes('bed')) {
      message = 'Selected bed already has an active admission or duplicate number in this ward.';
    } else if (fields.length > 0) {
      message = `Duplicate value for ${fields.join(', ')}.`;
    } else {
      message = 'Resource conflict: duplicate record.';
    }
  }

  // Mongoose validation error
  if (err.name === 'ValidationError') {
    statusCode = 422;
    errors = Object.values(err.errors).map((e) => ({
      field: e.path,
      message: e.message,
    }));
    message = errors.map((e) => e.message).join('; ');
  }

  // Multer file upload error
  if (err.name === 'MulterError') {
    statusCode = 400;
    message = err.message;
  }

  // Missing file on disk
  if (err.code === 'ENOENT') {
    statusCode = 404;
    message = 'Requested resource file not found.';
  }

  if (statusCode >= 500 && process.env.NODE_ENV === 'production') {
    message = 'An unexpected server error occurred.';
  }

  res.status(statusCode).json({
    success: false,
    message,
    ...(errors ? { errors } : {}),
  });
};

export { notFound, errorHandler };

import mongoose from 'mongoose';

let transactionSupported = false;

const detectTransactionSupport = async () => {
  try {
    const admin = mongoose.connection.db.admin();
    const hello = await admin.command({ hello: 1 });
    // Transactions require a replica set member (setName) or mongos router
    transactionSupported = Boolean(hello.setName || hello.msg === 'isdbgrid');
  } catch {
    transactionSupported = false;
  }
  return transactionSupported;
};

const connectDB = async (uri = process.env.MONGO_URI) => {
  if (!uri) {
    throw new Error('MONGO_URI environment variable is required');
  }

  mongoose.set('strictQuery', true);
  const conn = await mongoose.connect(uri);
  await detectTransactionSupport();
  return conn;
};

const supportsTransactions = () => transactionSupported;

export { connectDB, detectTransactionSupport, supportsTransactions };

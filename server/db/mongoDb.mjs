import { MongoClient } from 'mongodb';

const CLIENT_PROMISE_KEY = Symbol.for('examtrack.mongoClientPromise');

function getMongoConfiguration(env = process.env) {
  const uri = String(env.MONGODB_URI || '').trim();
  const databaseName = String(env.MONGODB_DATABASE || '').trim();

  if (!uri || !databaseName) {
    throw new Error('MongoDB configuration missing. Set MONGODB_URI and MONGODB_DATABASE.');
  }

  return { uri, databaseName };
}

export async function getMongoDatabase(env = process.env) {
  const { uri, databaseName } = getMongoConfiguration(env);
  let clientPromise = globalThis[CLIENT_PROMISE_KEY];

  if (!clientPromise) {
    const client = new MongoClient(uri, {
      appName: 'ExamTrack',
      maxPoolSize: 10,
      serverSelectionTimeoutMS: 10000,
    });
    clientPromise = client.connect().catch((error) => {
      delete globalThis[CLIENT_PROMISE_KEY];
      throw error;
    });
    globalThis[CLIENT_PROMISE_KEY] = clientPromise;
  }

  const client = await clientPromise;
  return client.db(databaseName);
}

export async function verifyMongoDatabase(env = process.env) {
  const db = await getMongoDatabase(env);
  await db.command({ ping: 1 });
  return {
    connected: true,
    database: db.databaseName,
    checkedAt: new Date().toISOString(),
  };
}

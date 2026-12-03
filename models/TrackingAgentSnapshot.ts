import mongoose, { Schema, Document, Model } from 'mongoose';

export interface ITrackingAgentSnapshot extends Document {
  snapshotKey: string;
  runAt: string;
  window: string;
  totalTracked: number;
  successful: number;
  failed: number;
  durationMs: number;
  memoryMb: number;
  results: any[];
  failureList: any[];
  runHistory: Array<{
    runAt: string;
    source: string;
    totalTracked: number;
    successful: number;
    failed: number;
    changedCount: number;
    durationMs: number;
    memoryMb: number;
  }>;
  updatedAt: Date;
}

const TrackingAgentSnapshotSchema = new Schema<ITrackingAgentSnapshot>(
  {
    snapshotKey: { type: String, unique: true, default: 'latest_tracking_agent_snapshot' },
    runAt: { type: String, default: '' },
    window: { type: String, default: '12:00 AM – 08:00 AM IST Daily Window' },
    totalTracked: { type: Number, default: 0 },
    successful: { type: Number, default: 0 },
    failed: { type: Number, default: 0 },
    durationMs: { type: Number, default: 0 },
    memoryMb: { type: Number, default: 0 },
    results: { type: Schema.Types.Mixed, default: [] },
    failureList: { type: Schema.Types.Mixed, default: [] },
    runHistory: { type: Schema.Types.Mixed, default: [] },
  },
  {
    timestamps: true,
    collection: 'tracking_agent_snapshots',
  }
);

const TrackingAgentSnapshot: Model<ITrackingAgentSnapshot> =
  mongoose.models.TrackingAgentSnapshot ||
  mongoose.model<ITrackingAgentSnapshot>('TrackingAgentSnapshot', TrackingAgentSnapshotSchema);

export default TrackingAgentSnapshot;

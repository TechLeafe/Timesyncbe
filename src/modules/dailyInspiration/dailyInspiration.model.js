const mongoose = require("mongoose");

const dailyInspirationSchema = new mongoose.Schema(
  {
    date: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },

    category: {
      type: String,
      required: true,
      enum: ["Motivation", "Technology", "Science"],
    },

    content: {
      type: String,
      required: true,
      trim: true,
    },

    author: {
      type: String,
      trim: true,
      default: null,
    },

    source: {
      type: String,
      required: true,
      trim: true,
    },

    sourceUrl: {
      type: String,
      trim: true,
      default: null,
    },

    sourceLicense: {
      type: String,
      trim: true,
      default: null,
    },

    contentOrigin: {
      type: String,
      enum: ["external", "stored-fallback"],
      default: "external",
    },

    contentHash: {
      type: String,
      trim: true,
      lowercase: true,
      default: null,
    },

    externalId: {
      type: String,
      trim: true,
      default: null,
    },

    publishedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  },
);

// Prevent duplicate external content.
// Fallback records may have a null hash.
dailyInspirationSchema.index(
  { contentHash: 1 },
  {
    unique: true,
    partialFilterExpression: {
      contentHash: { $type: "string" },
    },
  },
);

module.exports =
  mongoose.models.DailyInspiration ||
  mongoose.model("DailyInspiration", dailyInspirationSchema);

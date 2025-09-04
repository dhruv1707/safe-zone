import express from "express";
import mongoose from "mongoose";
import dotenv from "dotenv";
import authRouter from "./routes/auth.js";
import layersRouter from "./routes/layers.js";
import reportsRouter from "./routes/reports.js";
import findRoutesRouter from "./routes/findRoute.js";
import cors from "cors";

dotenv.config();

const app = express();
app.use(cors());
app.use(express.json({ limit: "20mb" }));

app.use((req, _res, next) => {
  console.log(req.method, req.originalUrl);
  next();
});

app.use("/api/auth", authRouter);
app.use("/api/layers", layersRouter);
app.use("/api/reports", reportsRouter);
app.use("/api/route", findRoutesRouter);

app.get("/api/__health", (_req, res) => res.send("OK"));

const PORT = process.env.PORT;
app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
mongoose
  .connect(process.env.MONGO_URI, { dbName: "SafeZone" })
  .then(async () => {
    console.log("Mongoose connected successfully");
    console.log("DB:", mongoose.connection.db.databaseName);
    const cols = await mongoose.connection.db.listCollections().toArray();
    console.log(
      "Collections:",
      cols.map((c) => c.name)
    );
  })
  .catch((err) => console.error("MongoDB connection error:", err));

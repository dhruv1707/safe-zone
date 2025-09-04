import { Router } from "express";
import { Report } from "../schema.js";
import { authRequired, protectMod } from "../middlewares.js";
import { getImageFromS3, SendImageToS3 } from "./awsSdk.js";

const router = Router();

router.get("/", async (req, res) => {
  try {
    const bbox = (req.query.bbox || "").split(",").map(Number);
    if (bbox.length != 4 || bbox.some(Number.isNaN)) {
      return res
        .status(400)
        .json({ error: "bbox=minLon,minLat,maxLon,maxLat is required" });
    }
    const [minLon, minLat, maxLon, maxLat] = bbox;
    const since = req.query.since ? new Date(req.query.since) : null;
    // Build the polygon
    const polygon = [
      [minLon, minLat],
      [maxLon, minLat],
      [maxLon, maxLat],
      [minLon, maxLat],
      [minLon, minLat],
    ];
    const query = {
      approved: true,
      deletedAt: null,
      ...(since ? { updatedAt: { $gt: since } } : {}),
      loc: {
        $geoWithin: {
          $geometry: { type: "Polygon", coordinates: [polygon] },
        },
      },
    };
    const neighbouringReports = await Report.find(query)
      .sort({ updatedAt: -1 })
      .limit(1000)
      .lean();

    const bucket = process.env.BUCKET;
    console.log("Bucket: ", bucket);
    const neighbouringReportsWithImage = await Promise.allSettled(
      neighbouringReports.map(async (r) => ({
        ...r,
        photoUrl: await getImageFromS3(bucket, `${r._id}`).catch((err) => {
          console.error("[photo fail]", i, r._id, err?.name || err);
          return null;
        }),
      }))
    );

    console.log(
      "Get request result with s3 url: ",
      neighbouringReportsWithImage
    );

    return res.json({
      features: neighbouringReportsWithImage.map((r) => ({
        id: r.value._id,
        type: r.value.type,
        status: r.value.status,
        attrs: r.value.attrs,
        coords: {
          lat: r.value.loc.coordinates[1],
          lon: r.value.loc.coordinates[0],
        },
        photoUrl: r.value.photoUrl || null,
        note: r.value.note || null,
        updatedAt: r.value.updatedAt,
      })),
      serverTime: new Date().toISOString(),
    });
  } catch (error) {
    res.status(500).json({ error: error.message || "Failed to fetch reports" });
  }
});

router.post("/", authRequired, async (req, res) => {
  try {
    const { type, status, note, coords, photoBlob } = req.body || {};
    if (!type || !coords?.lat || !coords?.lon) {
      return res
        .status(400)
        .json({ error: "type and coords.lat/lon are required" });
    }
    console.log("Payload: ", req.body);

    const bucket = process.env.BUCKET;
    const doc = await Report.create({
      type,
      status: status,
      attrs: "",
      note: note,
      //   photoBlob: photoBlob,
      loc: { type: "Point", coordinates: [coords.lon, coords.lat] },
      approved: false,
      createdBy: req.user?.id || null,
    });
    if (photoBlob) {
      let buf;
      try {
        buf = Buffer.from(photoBlob, "base64");
      } catch (error) {
        return res.status(400).json({ error: "Invalid base64 for photoBlob" });
      }

      await SendImageToS3(bucket, `${doc._id}`, buf);
    }
    return res.json({ ok: true, reportId: doc._id });
  } catch (error) {
    return res
      .status(500)
      .json({ error: error.message || "Failed to create a report" });
  }
});

router.get("/pending", authRequired, protectMod, async (req, res) => {
  try {
    const query = { approved: false, deletedAt: null };
    const pendingReports = await Report.find(query)
      .sort({ updatedAt: -1 })
      .limit(200)
      .lean();
    if (pendingReports.length === 0) {
      return res.json({ features: [], message: "Nothing pending" });
    }
    return res.json({
      features: pendingReports.map((r) => ({
        id: r._id,
        type: r.type,
        status: r.status,
        attrs: r.attrs,
        coords: { lat: r.loc.coordinates[1], lon: r.loc.coordinates[0] },
        photoUrl: r.photoUrl || null,
        note: r.note || null,
        approved: r.approved,
        updatedAt: r.updatedAt,
      })),
      serverTime: new Date().toISOString(),
    });
  } catch (error) {
    return res
      .status(500)
      .json({ error: error.message || "GET pending failed" });
  }
});

router.post("/:id/approve", authRequired, protectMod, async (req, res) => {
  try {
    const { id } = req.params;
    const doc = await Report.findByIdAndUpdate(
      id,
      { $set: { approved: true, deletedAt: null } },
      { new: true }
    ).lean();
    if (!doc) {
      return res.status(404).json({ error: "Not found" });
    }
    return res.json({ ok: true, id: doc._id });
  } catch (error) {
    return res.status(500).json({ error: error.message || "Approve failed" });
  }
});

router.post("/:id/reject", authRequired, protectMod, async (req, res) => {
  try {
    const { id } = req.params;
    const doc = await Report.findByIdAndUpdate(
      id,
      { $set: { approved: false, deletedAt: new Date() } },
      { new: true }
    ).lean();
    if (!doc) {
      return res.status(404).json({ error: "Not found" });
    }
    return res.json({ ok: true, id: doc._id });
  } catch (error) {
    return res.status(500).json({ error: error.message || "Reject failed" });
  }
});

router.put("/:id", authRequired, protectMod, async (req, res) => {
  try {
    const { id } = req.params;
    const { type, status, attrs, note, photoBlob, coords } = req.body || {};
    const $set = {};
    const bucket = process.env.BUCKET;
    console.log("Photo url PUT request: ", photoBlob);
    if (typeof type === "string") $set.type = type;
    if (typeof status === "string") $set.status = status;
    if (attrs & (typeof attrs === "object")) $set.attrs = attrs;
    if (typeof note === "string") $set.note = note;
    if (
      coords &&
      typeof coords.lat === "number" &&
      typeof coords.lon === "number"
    ) {
      if (
        coords.lat < -90 ||
        coords.lat > 90 ||
        coords.lon < -180 ||
        coords.lon > 180
      ) {
        return res.status(400).json({ error: "Invalid coords" });
      }
      $set.loc = { type: "Point", coordinates: [coords.lon, coords.lat] };
    }
    if (Object.keys($set).length === 0) {
      return res.status(400).json({ message: "No fields to be updated" });
    }

    const doc = await Report.findById(id).lean();
    //   { $set },
    //   { new: true, runValidators: true }
    // ).lean();

    if (!doc) return res.status(404).json({ error: "Report not found" });

    if (photoBlob) {
      let buff;
      try {
        buff = Buffer.from(photoBlob, "base64");
      } catch (error) {
        return res.status(400).json({ error: "Invalid base64 for photoBlob" });
      }
      await SendImageToS3(bucket, `${doc._id}`, buff);
    }

    const photoUrl = await getImageFromS3(bucket, `${doc._id}`);
    if (typeof photoUrl === "string") $set.photoUrl = photoUrl;

    const docUpdated = await Report.findByIdAndUpdate(
      id,
      { $set },
      { new: true, runValidators: true }
    ).lean();

    return res.json({
      ok: true,
      feature: {
        id: docUpdated._id,
        type: docUpdated.type,
        status: docUpdated.status,
        attrs: docUpdated.attrs,
        note: docUpdated.note,
        photoUrl: docUpdated.photoUrl,
        coords: {
          lat: docUpdated.loc.coordinates[1],
          lon: docUpdated.loc.coordinates[0],
        },
        approved: true,
        updatedAt: docUpdated.updatedAt,
        createdAt: docUpdated.createdAt,
      },
    });
  } catch (error) {
    res
      .status(500)
      .json({ error: error.message || `Failed to update report: ${id}` });
  }
});

export default router;

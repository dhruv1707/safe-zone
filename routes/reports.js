import { Router } from "express";
import { Report } from "../schema.js";
import { authRequired, protectMod } from "../middlewares.js";

const router = Router()

router.get("/", async(req, res) => {
    try {
        const bbox = (req.query.bbox || '').split(',').map(Number)
        if (bbox.length != 4 || bbox.some(Number.isNaN)){
            return res.status(400).json({ error: 'bbox=minLon,minLat,maxLon,maxLat is required' });

        }
        const [minLon, minLat, maxLon, maxLat] = bbox
        const since = req.query.since ? new Date(req.query.since) : null
        // Build the polygon
        const polygon = [
            [minLon, minLat],
            [maxLon, minLat],
            [maxLon, maxLat],
            [minLon, maxLat],
            [minLon, minLat]
        ]
        const query = {
            approved: true,
            deletedAt: null,
            ...(since ? {updatedAt: {$gt: since}} : {}),
            loc: {
                $geoWithin: {
                    $geometry: {type: "Polygon", coordinates: [polygon]},
                },
            },
        }
        const neighbouringReports = await Report.find(query)
        .sort({updatedAt: -1})
        .limit(1000)
        .lean()

        return res.json({
            features: neighbouringReports.map(r => ({
                id: r._id,
                type: r.type,
                status: r.status,
                attrs: r.attrs,
                coords: { lat: r.loc.coordinates[1], lon: r.loc.coordinates[0] },
                photoUrl: r.photoUrl || null,
                note: r.note || null,
                updatedAt: r.updatedAt,
            })),
            serverTime: new Date().toISOString(),
            })
        }
     catch (error) {
        res.status(500).json({ error: error.message || 'Failed to fetch reports' });
    }
})

router.post("/", authRequired, async(req, res) => {
    try {
        const {type, status, attrs, note, photoUrl, coords} = req.body || {}
        if (!type || !coords?.lat || !coords?.lon) {
            return res.status(400).json({ error: 'type and coords.lat/lon are required' });
        }

        const doc = await Report.create({
            type,
            status: status,
            attrs: attrs,
            note: note,
            photoUrl: photoUrl,
            loc: {type: 'Point', coordinates: [coords.lon, coords.lat]},
            approved: false,
            createdBy: req.user?.id || null,
        })
        return res.json({ok: true, reportId: doc._id})
    } catch (error) {
        return res.status(500).json({error: error.message || "Failed to create a report"})
    }
})

router.get("/pending", authRequired, protectMod, async(req, res) => {
    try {
        const query = {approved: false, deletedAt: null}
        const pendingReports = await Report.find(query)
                                            .sort({updatedAt: -1})
                                            .limit(200)
                                            .lean()
        if (pendingReports.length === 0){
            return res.json({features: [], message: "Nothing pending"})
        }
        return res.json({
            features: pendingReports.map(r => ({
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
        })
    } catch (error) {
        return res.status(500).json({error: error.message || "GET pending failed"})
    }
})

router.post("/:id/approve", authRequired, protectMod, async(req, res) => {
    try {
        const {id} = req.params
        const doc = await Report.findByIdAndUpdate(
            id,
            {$set: {approved: true, deletedAt: null}},
            {new: true}
        ).lean()
        if (!doc) {
            return res.status(404).json({ error: 'Not found' });
        }
        return res.json({ ok: true, id: doc._id });
    } catch (error) {
        return res.status(500).json({error: error.message || "Approve failed"})
    }
});

router.post("/:id/reject", authRequired, protectMod, async(req, res) => {
    try {
        const {id} = req.params
        const doc = await Report.findByIdAndUpdate(
            id,
            {$set: {approved: false, deletedAt: new Date()}},
            {new: true}
        ).lean()
        if (!doc) {
            return res.status(404).json({ error: 'Not found' });
        }
        return res.json({ ok: true, id: doc._id });
    } catch (error) {
        return res.status(500).json({error: error.message || "Reject failed"})
    }
})

router.put("/:id", authRequired, protectMod, async(req, res) => {
    try {
        const {id} = req.params
        const {type, status, attrs, note, photoUrl, coords} = req.body || {}
        const $set = {}

        if (typeof type === "string") $set.type = type
        if (typeof status === "string") $set.status = status
        if (attrs & typeof attrs === "object") $set.attrs = attrs
        if (typeof note === "string") $set.note = note
        if (typeof photoUrl === "string") $set.photoUrl = photoUrl
        if (coords && typeof coords.lat === "number" && typeof coords.lon === "number") {
            if (coords.lat < -90 || coords.lat > 90 || coords.lon < -180 || coords.lon > 180) {
                return res.status(400).json({ error: 'Invalid coords' });
            }
            $set.loc = {type: "Point", coordinates: [coords.lon, coords.lat]}
        }
        if (Object.keys($set).length === 0){
            return res.status(400).json({message: "No fields to be updated"})
        }

        const doc = await Report.findByIdAndUpdate(id,
            { $set },
            {new: true, runValidators: true}
        ).lean()

        if (!doc) return res.status(404).json({ error: 'Report not found' });

        return res.json({ok: true, 
            feature: {
                id: doc._id,
                type: doc.type,
                status: doc.status,
                attrs: doc.attrs,
                note: doc.note,
                photoUrl: doc.photoUrl,
                coords: { lat: doc.loc.coordinates[1], lon: doc.loc.coordinates[0] },
                approved: true,
                updatedAt: doc.updatedAt,
                createdAt: doc.createdAt
            }
        })
    } catch (error) {
        res.status(500).json({ error: error.message || `Failed to update report: ${id}`});
    }
})



export default router;
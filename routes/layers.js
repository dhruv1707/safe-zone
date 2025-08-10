import { Router } from "express";

const router = Router()

router.get("/", (req, res) => {
    return res.json({
        layers:[
            {key: "camp", label: "Relief Camps", color: "#2ecc71", icon: "camp"},
            {key: "medical_tent", label: "Medical Tents", color: "#9b59b6", icon: "medical_tents"},
            {key: "water_point", label: "Water Point", color: "#3498db", icon: "water_points"},
            {key: "latrine", label: "Latrine", color: "#d35400", icon: "latrine"},
            {key: "hazard", label: "Hazard", color: "#e74c3c", icon: "hazard"},
            {key: "checkpoint", label: "Checkpoint", color: "#f39c12", icon: "checkpoint"},
        ]
    })
})

export default router
import { Router } from "express";
import axios from "axios";

const router = Router()

router.get("/", async(req, res) => {
    try {
        const profile = req.query.profile || "foot"
        const raw = req.query.coordinates;
        
        const coordinates = raw.split(",").map(v => Number(v));
        
        if (coordinates.length != 4 || coordinates.some(Number.isNaN)){
            return res.status(400).json({ error: 'coordinates=fromLon,fromLat,toLon,toLat is required' });

        }
        const fromCoords = coordinates.slice(0, 2)
        const toCoords = coordinates.slice(2, 4)
        console.log(fromCoords, toCoords)
        console.log(process.env.ROUTE_URL)
        console.log(req.url);

        const {data} = await axios.get(`${process.env.ROUTE_URL}/v1/${profile}/${fromCoords[0]},${fromCoords[1]};${toCoords[0]},${toCoords[1]}?steps=true&geometries=geojson`)
        console.log(data.routes[0].legs[0].steps[0].mode)
        return res.status(200).json({route: data, message: "Route created successfully"})

    } catch (error) {
        console.error(error || "Error fecthing the route")
        return res.status(500).json({message: error})
    }
})

export default router
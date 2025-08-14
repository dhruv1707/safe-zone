import jwt from "jsonwebtoken"

export const authRequired = async(req, res, next) => {
    try {
        const auth = req.headers.authorization || ""
        const [, token] = auth.split(" ")
        if (!token) {
            return res.status(401).json({ message: "Missing Bearer token" });
        }
        const verifiedToken = jwt.verify(token, process.env.JWT_SECRET)
        req.user = {id: verifiedToken.userId, role: verifiedToken.role}
        next()
    } catch (error) {
        return res.status(401).json({ message: "Invalid or expired token" });
    }
}


export const protectMod = async(req, res, next) => {
    const {role} = req.user
    if (role !== 'admin') {
        return res.status(403).json({ message: 'Access denied, moderators only' });
    }
    next()
}
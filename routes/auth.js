import { Router } from "express";
import { User } from "../schema.js";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { authRequired } from "../middlewares.js";

console.log("auth.js router loaded");

const router = Router()
router.post("/register", async (req, res) => {
    const {username, email, password, role} = req.body
    
    const userRole = role === "mod" ? "mod": "user"
    const existingUser = await User.findOne({email})
    if (existingUser) {
        return res.status(400).json({ message: 'User already exists' });
    }
    try {
        const salt = await bcrypt.genSalt(10)
        const hashedPassword = await bcrypt.hash(password, salt)
        const newUser = new User({
            username,
            email,
            password: hashedPassword,
            role: userRole
        })
        await newUser.save()
        const token = await jwt.sign(
            {userId: newUser._id, role: newUser.role},
            process.env.JWT_SECRET,
            {expiresIn: '1h'}
        )
        res.status(201).json({ message: 'User registered successfully', token });
    } catch (error) {
        res.status(500).json({ message: 'Server error', error: err.message });
    }
})

router.post("/login", async (req, res) => {
    try{
        const {email, password} = req.body
        if (!email || !password) {
            return res.status(400).json({ message: "Email and password are required" });
        }
        const user = await User.findOne({email: email.toLowerCase()})
        if (!user) {
            return res.status(401).json({ message: "Invalid email" });
        }
        const ok = await bcrypt.compare(password, user.password);
        if (!ok) return res.status(401).json({ message: "Invalid password" });
        
        const token = jwt.sign(
            {userId: user._id, role: user.role, scope: "login"},
            process.env.JWT_SECRET,
            {expiresIn: '3h'}
        )
        return res.json({
            message: "Logged in",
            token,
            user: {id: user._id, username: user.username, role: user.role}
        })

    } catch(error){
        return res.status(500).json({ message: "Server error", error: error.message });
}
})

router.post("/verify",async(req, res) => {
    const {token} = req.body
    console.log("Token: ", token)

    if (!token) {
        return res.status(400).json({ message: 'Token is required' });
    }
    try {
        const decoded = await jwt.verify(token, process.env.JWT_SECRET)
        console.log(decoded)
        res.status(200).json({ message: 'Token is valid', userId: decoded.userId, role: decoded.role });
    } catch (error) {
        res.status(401).json({ message: 'Invalid or expired token', error: err.message });
    }
})

router.post("/mcp/token", authRequired, async(req, res) => {
    const {phoneNumber} = req.body
    if (!phoneNumber) {
        return res.status(400).json({ message: "Phone Number is required" })
    }
    const phone_digits = phoneNumber.replace(/\D/g, "");  
    if (!/^\d{10,15}$/.test(phone_digits)) {
        return res.status(400).json({ message: "Phone number must be digits with country code (10–15 digits)" });
    }
    const role = req.user.role
    try {
        const payload = {
            sub: phoneNumber,
            role,
            scope: "mcp"
        }
        const mcpToken = await jwt.sign(payload, process.env.JWT_SECRET, {expiresIn: '3h', algorithm:"HS256"})
        const paste = `/mcp connect https://mcp-sever-safezone-teajv.ondigitalocean.app/mcp ${mcpToken}`

        return res.json({ message: "OK", paste })
    } catch (error) {
        return res.status(500).json({ message: "Server error", error: error.message });
    }
})

export default router
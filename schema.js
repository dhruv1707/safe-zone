import mongoose from "mongoose";

const userSchema = new mongoose.Schema({
    username: {type: String, required: true},
    email: {type: String, required: true},
    password: {type: String, required: true},
    role: { type: String, enum: ['user', 'mod'], default: 'user' }
})

const reportsSchema = new mongoose.Schema({
    type: {
        type: String,
        enum: ['camp', 'medical_tent', 'water_point', 'latrine', 'hazard', 'checkpoint'],
        required: true
    },
    status: {type: String, default: 'unknown'}, // eg 'working','dry','open','closed','full_queue'
    attrs: {type: mongoose.Schema.Types.Mixed, default: {}}, // { waitTime:'5-15', queue:'10-30', ... }
    note: {type: String},
    photoUrl: {type: String},
    loc: {
        type: {
            type: String,
            enum: ['Point'],
            required: true
        },
        coordinates: {
            type: [Number],
            required: true, 
            validate: v => v.length === 2,
        }
    },
    approved: { type: Boolean, default: false },
    deletedAt: { type: Date, default: null },
    createdBy: { type: String },
},
{ timestamps: true }
)
reportsSchema.index({ loc: '2dsphere' });
reportsSchema.index({ approved: 1, deletedAt: 1, updatedAt: -1 })

export const User = mongoose.model('User', userSchema)
export const Report = mongoose.model('Report', reportsSchema)
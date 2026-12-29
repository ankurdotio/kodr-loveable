import mongoose from "mongoose";

const messageSchema = new mongoose.Schema({
    conversation: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Conversation",
        required: true
    },
    role: {
        type: String,
        enum: [ "user", "tool", "assistant" ],
        default: "user",
        required: true
    },
    content: {
        type: String,
        required: function () {
            if (this.role === "user") {
                return true;
            } else if (this.role === "assistant" && this.tool_calls.length > 0) {
                return false;
            }
            return true;
        }
    },
    tool_calls: [
        {
            name: {
                type: String,
                required: true
            },
            args: {
                type: mongoose.Schema.Types.Mixed
            },
            tool_call_id: {
                type: String,
                required: true
            }
        }
    ],
    tool_call_id: {
        type: String,
        required: function () {
            return this.role === "tool"
        }
    }
}, { timestamps: true })


export default mongoose.model("Message", messageSchema);
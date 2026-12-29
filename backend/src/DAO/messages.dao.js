import Message from '../models/messages.model.js';

/** @typedef {import('mongoose').Types.ObjectId|string} ObjectId */

/**
 * @typedef {object} MessageInput
 * @property {ObjectId} conversation
 * @property {'user'|'tool'|'assistant'} [role] Defaults to user.
 * @property {string} [content] Required unless the assistant supplies tool calls.
 * @property {{ name: string, args?: unknown, tool_call_id: string }[]} [tool_calls]
 * @property {string} [tool_call_id] Required for tool messages.
 */

/**
 * Save a message. Record its creation time with the conversation DAO if needed.
 * @param {MessageInput} input Message data.
 * @returns {Promise<InstanceType<typeof Message>>} The created message.
 */
export async function createMessage(input) {
  return Message.create(input);
}

/**
 * Look up a message by ID.
 * @param {ObjectId} id Message ID.
 * @returns {Promise<InstanceType<typeof Message>|null>} Message or null.
 */
export async function findMessageById(id) {
  return Message.findById(id);
}

/**
 * Load one conversation's message history, oldest first.
 * @param {ObjectId} conversationId Conversation ID.
 * @returns {Promise<InstanceType<typeof Message>[]>} Matching messages.
 */
export async function findMessagesByConversation(conversationId) {
  return Message.find({ conversation: conversationId }).sort({ createdAt: 1, _id: 1 });
}

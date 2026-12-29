import Conversation from '../models/conversation.model.js';

/** @typedef {import('mongoose').Types.ObjectId|string} ObjectId */

/**
 * Create a conversation for a user and project.
 * @param {{ user: ObjectId, project: ObjectId }} input Conversation data.
 * @returns {Promise<InstanceType<typeof Conversation>>} The created conversation.
 */
export async function createConversation(input) {
  return Conversation.create(input);
}

/**
 * Look up a conversation by ID.
 * @param {ObjectId} id Conversation ID.
 * @returns {Promise<InstanceType<typeof Conversation>|null>} Conversation or null.
 */
export async function findConversationById(id) {
  return Conversation.findById(id);
}

/**
 * List a user's conversations in a project, most recently active first.
 * @param {ObjectId} userId User ID.
 * @param {ObjectId} projectId Project ID.
 * @returns {Promise<InstanceType<typeof Conversation>[]>} Matching conversations.
 */
export async function findConversationsByUserAndProject(userId, projectId) {
  return Conversation.find({ user: userId, project: projectId }).sort({ lastMessageAt: -1, _id: -1 });
}

/**
 * Record a saved message's timestamp without moving conversation activity backward.
 * @param {ObjectId} id Conversation ID.
 * @param {Date} lastMessageAt The saved message's creation time.
 * @returns {Promise<InstanceType<typeof Conversation>|null>} Updated conversation or null.
 */
export async function updateConversationLastMessageAt(id, lastMessageAt) {
  return Conversation.findByIdAndUpdate(id, { $max: { lastMessageAt } }, { new: true });
}

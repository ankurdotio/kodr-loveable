import { Project } from '../models/project.model.js';

/**
 * Create a project associated with an owning user.
 * @param {{ name: string, owner: import('mongoose').Types.ObjectId|string }} input Project data.
 * @returns {Promise<import('mongoose').Document>} The created project.
 */
export async function createProject(input) {
  return Project.create(input);
}

/**
 * Look up a project by its ID.
 * @param {string} id Project ID.
 * @returns {Promise<import('mongoose').Document|null>} Project document or null.
 */
export async function findProjectById(id) {
  return Project.findById(id);
}

/**
 * List projects owned by a specific user, newest first.
 * @param {string} ownerId Owner user ID.
 * @returns {Promise<import('mongoose').Document[]>} Owned project documents.
 */
export async function findProjectsByOwner(ownerId) {
  return Project.find({ owner: ownerId }).sort({ createdAt: -1 });
}

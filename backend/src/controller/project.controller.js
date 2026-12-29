import { createProject, findProjectById, findProjectsByOwner } from '../DAO/project.dao.js';
import { AppError } from '../utils/AppError.js';
import { sendSuccess } from '../utils/apiResponse.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { issuePreviewToken } from '../utils/jwt.js';
import { setupPod, deletePod } from '../services/kubernetes/pod.service.js';

function toPublicProject(project) {
  return {
    id: project.id,
    name: project.name,
    owner: String(project.owner),
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
  };
}

/**
 * Create a private project owned by the authenticated user.
 * @type {import('express').RequestHandler}
 */
export const create = asyncHandler(async (req, res) => {
  const { name } = req.body;
  const project = await createProject({ name, owner: req.user.id });
  sendSuccess(res, 201, 'Project created', { project: toPublicProject(project) });
});

/**
 * List projects owned by the authenticated user.
 * @type {import('express').RequestHandler}
 */
export const list = asyncHandler(async (req, res) => {
  const projects = await findProjectsByOwner(req.user.id);
  sendSuccess(res, 200, 'Projects loaded', { projects: projects.map(toPublicProject) });
});

/**
 * Issue a short-lived project-scoped preview credential for the verified project owner.
 * @type {import('express').RequestHandler}
 */
export const createPreviewSession = asyncHandler(async (req, res) => {
  const project = await findProjectById(req.params.projectId);

  if (!project) throw new AppError(404, 'Project not found');

  if (String(project.owner) !== String(req.user.id)) {
    throw new AppError(403, 'Access denied');
  }

  await setupPod(project.id);

  const { token, expiresIn } = issuePreviewToken({
    userId: req.user.id,
    projectId: project.id,
  });

  // The token goes to the frontend, which hands it to Router's /__auth.
  // Router sets a host-only cookie on <projectId>.preview.*; this API host can't set one there.
  res.set('Cache-Control', 'no-store');

  sendSuccess(res, 200, 'Preview session created', {
    previewToken: token,
    expiresIn,
  });
});
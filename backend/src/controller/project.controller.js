import { createProject, findProjectById, findProjectsByOwner } from '../DAO/project.dao.js';
import { env } from '../config/env.js';
import { AppError } from '../utils/AppError.js';
import { sendSuccess } from '../utils/apiResponse.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { issuePreviewToken } from '../utils/jwt.js';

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

  const { token, expiresIn } = issuePreviewToken({
    userId: req.user.id,
    projectId: project.id,
  });

  res.set('Cache-Control', 'no-store');
  if (env.previewCookieDomain) {
    res.cookie('previewToken', token, {
      httpOnly: true,
      secure: env.nodeEnv === 'production',
      sameSite: 'lax',
      domain: project.id + env.previewCookieDomain,
      path: '/',
      maxAge: expiresIn * 1000,
    });
  }

  sendSuccess(res, 200, 'Preview session created', {
    previewToken: token,
    expiresIn,
  });
});

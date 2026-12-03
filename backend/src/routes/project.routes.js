import { Router } from 'express';
import { create, createPreviewSession, list } from '../controller/project.controller.js';
import { authenticate } from '../middleware/auth.middleware.js';
import { validate } from '../middleware/validate.middleware.js';
import { createProjectValidator, projectIdParamValidator } from '../validators/project.validator.js';

/** Authenticated project routes. */
export const projectRoutes = Router();

projectRoutes.use(authenticate);
projectRoutes.post('/', createProjectValidator, validate, create);
projectRoutes.get('/', list);
projectRoutes.post('/:projectId/preview-session', projectIdParamValidator, validate, createPreviewSession);

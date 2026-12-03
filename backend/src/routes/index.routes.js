import { Router } from 'express';
import { authRoutes } from './auth.routes.js';
import { projectRoutes } from './project.routes.js';

/** Versioned application routes. */
export const routes = Router();


routes.get('/health', (req, res) => {
  res.status(200).send('OK');
});


routes.use('/auth', authRoutes);
routes.use('/projects', projectRoutes);

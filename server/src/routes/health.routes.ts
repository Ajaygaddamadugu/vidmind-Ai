import { Router } from 'express';
import { asyncHandler } from '../middleware/errorHandler';
import { ytdlpHealthReport } from '../services/ytdlp-runtime.service';

const router = Router();

/** GET /api/health/ytdlp — versions, PO Token provider status and memory. No secrets, no outbound calls. */
router.get(
  '/ytdlp',
  asyncHandler(async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, data: await ytdlpHealthReport() });
  })
);

export default router;

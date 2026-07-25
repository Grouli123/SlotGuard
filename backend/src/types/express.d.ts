import "express";

declare global {
  namespace Express {
    interface Request {
      channel?: string;
      admin?: {
        id: number;
        login: string;
        role: string;
      };
    }
  }
}

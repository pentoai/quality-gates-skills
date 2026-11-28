import { ping } from "./ping.js";

export const pong = (n: number): number => (n > 0 ? ping(n - 1) : 0);

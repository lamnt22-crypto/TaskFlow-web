/**
 * Lightweight concurrency queue for AI calls so burst multi-user traffic
 * cannot exhaust Render memory or hit instant provider bursts.
 */
class AIConcurrencyQueue {
  constructor({ concurrency = 6, maxQueueSize = 40 } = {}) {
    this.concurrency = concurrency;
    this.maxQueueSize = maxQueueSize;
    this.activeCount = 0;
    this.queue = [];
  }

  add(taskFn) {
    if (this.activeCount < this.concurrency) {
      return this._run(taskFn);
    }

    if (this.queue.length >= this.maxQueueSize) {
      const err = new Error('Hệ thống AI đang có nhiều người dùng cùng lúc. Vui lòng thử lại sau vài giây.');
      err.statusCode = 503;
      return Promise.reject(err);
    }

    return new Promise((resolve, reject) => {
      this.queue.push({ taskFn, resolve, reject });
    });
  }

  async _run(taskFn) {
    this.activeCount += 1;
    try {
      return await taskFn();
    } finally {
      this.activeCount -= 1;
      if (this.queue.length > 0) {
        const next = this.queue.shift();
        this._run(next.taskFn).then(next.resolve, next.reject);
      }
    }
  }

  getStats() {
    return {
      active: this.activeCount,
      queued: this.queue.length,
      concurrency: this.concurrency,
    };
  }
}

const aiQueue = new AIConcurrencyQueue({
  concurrency: parseInt(process.env.AI_QUEUE_CONCURRENCY, 10) || 6,
  maxQueueSize: parseInt(process.env.AI_QUEUE_MAX_SIZE, 10) || 40,
});

module.exports = {
  AIConcurrencyQueue,
  aiQueue,
};

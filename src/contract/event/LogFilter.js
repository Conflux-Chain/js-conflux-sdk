class LogFilter {
  constructor({ address, topics }, event) {
    this.address = address;
    this.topics = topics;
    Reflect.defineProperty(this, 'event', { value: event }); // XXX: use defineProperty to avoid from JSON.stringify
  }

  async getLogs(options = {}) {
    const networkId = this.event.conflux.networkId;
    const logs = await this.event.conflux.cfx.getLogs({ ...this, ...options });

    logs.forEach(log => {
      log.arguments = this.event.decodeLog(log, { networkId });
    });

    return logs;
  }

  async subscribeLogs(options = {}) {
    const networkId = this.event.conflux.networkId;
    const subscription = await this.event.conflux.subscribeLogs({ ...this, ...options });

    subscription.on('data', log => {
      log.arguments = this.event.decodeLog(log, { networkId });
    });

    return subscription;
  }
}

module.exports = LogFilter;

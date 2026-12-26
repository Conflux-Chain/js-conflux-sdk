const format = require('../../util/format');

function normalizeAddress(addr) {
  if (typeof addr !== 'string') {
    return null;
  }
  try {
    return format.hexAddress(addr).toLowerCase();
  } catch (e) {
    return addr.toLowerCase();
  }
}

function getExpectedAddresses(address) {
  if (!address) {
    return null;
  }
  const list = Array.isArray(address) ? address : [address];
  const normalized = list.map(normalizeAddress).filter(Boolean);
  return normalized.length ? new Set(normalized) : null;
}

class LogFilter {
  constructor({ address, topics }, event) {
    this.address = address;
    this.topics = topics;
    Reflect.defineProperty(this, 'event', { value: event }); // XXX: use defineProperty to avoid from JSON.stringify
  }

  _mergeOptions(options = {}) {
    const merged = { ...this };
    if (options && typeof options === 'object') {
      for (const [key, value] of Object.entries(options)) {
        if (value !== undefined) {
          merged[key] = value;
        }
      }
    }
    return merged;
  }

  async getLogs(options = {}) {
    const merged = this._mergeOptions(options);
    const expectedAddresses = getExpectedAddresses(merged.address);
    const logs = await this.event.conflux.cfx.getLogs(merged);

    logs.forEach(log => {
      if (expectedAddresses && log.address !== undefined && !expectedAddresses.has(normalizeAddress(log.address))) {
        throw new Error(`log address "${log.address}" does not match filter address`);
      }
      log.arguments = this.event.decodeLog(log);
    });

    return logs;
  }

  async subscribeLogs(options = {}) {
    const merged = this._mergeOptions(options);
    const expectedAddresses = getExpectedAddresses(merged.address);
    const subscription = await this.event.conflux.subscribeLogs(merged);

    subscription.on('data', log => {
      if (expectedAddresses && log.address !== undefined && !expectedAddresses.has(normalizeAddress(log.address))) {
        subscription.emit('error', new Error(`log address "${log.address}" does not match filter address`));
        return;
      }
      log.arguments = this.event.decodeLog(log);
    });

    return subscription;
  }
}

module.exports = LogFilter;

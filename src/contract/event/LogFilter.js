const format = require('../../util/format');
const Subscription = require('../../subscribe/Subscription');

function normalizeAddress(addr) {
  if (addr === undefined || addr === null) {
    return null;
  }
  try {
    return format.hexAddress(addr).toLowerCase();
  } catch (e) {
    return typeof addr === 'string' ? addr.toLowerCase() : null;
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

function isExpectedLogAddress(expectedAddresses, log) {
  if (!expectedAddresses) {
    return true;
  }
  return Boolean(log && expectedAddresses.has(normalizeAddress(log.address)));
}

class LogFilter {
  constructor({ address, topics }, event) {
    this.address = address;
    this.topics = topics;
    Reflect.defineProperty(this, 'event', { value: event }); // XXX: use defineProperty to avoid from JSON.stringify
  }

  _mergeOptions(options = {}) {
    const filtered = options && typeof options === 'object'
      ? Object.fromEntries(
        Object.entries(options).filter(([key, value]) => value !== undefined && key !== '__proto__'),
      )
      : {};
    return { ...this, ...filtered };
  }

  async getLogs(options = {}) {
    const merged = this._mergeOptions(options);
    const expectedAddresses = getExpectedAddresses(merged.address);
    const logs = await this.event.conflux.cfx.getLogs(merged);

    logs.forEach(log => {
      if (!isExpectedLogAddress(expectedAddresses, log)) {
        throw new Error(`log address "${log && log.address}" does not match filter address`);
      }
      log.arguments = this.event.decodeLog(log);
    });

    return logs;
  }

  async subscribeLogs(options = {}) {
    const merged = this._mergeOptions(options);
    const expectedAddresses = getExpectedAddresses(merged.address);
    const rawSubscription = await this.event.conflux.subscribeLogs(merged);
    const subscription = new Subscription(rawSubscription.id);

    rawSubscription.on('data', log => {
      if (!isExpectedLogAddress(expectedAddresses, log)) {
        if (subscription.listenerCount('error') > 0) {
          subscription.emit('error', new Error(`log address "${log && log.address}" does not match filter address`));
        }
        return;
      }
      log.arguments = this.event.decodeLog(log);
      subscription.emit('data', log);
    });
    rawSubscription.on('revert', (...args) => subscription.emit('revert', ...args));
    rawSubscription.on('error', err => {
      if (subscription.listenerCount('error') > 0) {
        subscription.emit('error', err);
      }
    });

    return subscription;
  }
}

module.exports = LogFilter;

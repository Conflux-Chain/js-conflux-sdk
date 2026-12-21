const { assert } = require('../../util');
const { assertArgNetworkIds } = require('../../rpc/txNetwork');

class LogFilter {
  constructor({ address, topics }, event, argNetworkIds = []) {
    this.address = address;
    this.topics = topics;
    Reflect.defineProperty(this, 'event', { value: event }); // XXX: use defineProperty to avoid from JSON.stringify
    if (argNetworkIds.length > 0) {
      Reflect.defineProperty(this, '_argNetworkIds', { value: [...argNetworkIds] });
    }
  }

  /**
   * Validate base32 indexed address arguments encoded into the filter's topics before executing it.
   * @private
   */
  async _validateTopicNetworkIds(options) {
    if (!Array.isArray(this._argNetworkIds) || this._argNetworkIds.length === 0) {
      return;
    }
    const usesOriginalTopics = !options
      || !('topics' in options)
      || options.topics === this.topics
      || (Array.isArray(options.topics) && Array.isArray(this.topics)
        && options.topics.length === this.topics.length
        && options.topics.every((t, i) => t === this.topics[i]));
    if (!usesOriginalTopics) {
      return;
    }
    const { conflux } = this.event;
    let { networkId } = conflux;
    if (networkId === undefined || networkId === null) {
      const status = await conflux.cfx.getStatus();
      assert(status && status.networkId !== undefined && status.networkId !== null, 'can not check the addresses, because the RPC does not return its networkId');
      networkId = status.networkId;
    }
    assertArgNetworkIds(this._argNetworkIds, networkId);
  }

  async getLogs(options = {}) {
    const networkId = this.event.conflux.networkId;
    const mergedOptions = { ...this, ...options };
    await this._validateTopicNetworkIds(options);
    const logs = await this.event.conflux.cfx.getLogs(mergedOptions);

    logs.forEach(log => {
      log.arguments = this.event.decodeLog(log, { networkId });
    });

    return logs;
  }

  async subscribeLogs(options = {}) {
    const networkId = this.event.conflux.networkId;
    const mergedOptions = { ...this, ...options };
    await this._validateTopicNetworkIds(options);
    const subscription = await this.event.conflux.subscribeLogs(mergedOptions);

    subscription.on('data', log => {
      log.arguments = this.event.decodeLog(log, { networkId });
    });

    return subscription;
  }
}

module.exports = LogFilter;

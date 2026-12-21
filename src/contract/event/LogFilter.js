const { assert } = require('../../util');
const { hasNetworkPrefix } = require('../../util/address');
const { assertArgNetworkIds } = require('../../rpc/txNetwork');

function hasLogAddressPrefix(address) {
  if (!address) {
    return false;
  }
  const list = Array.isArray(address) ? address : [address];
  return list.some(addr => Boolean(addr) && hasNetworkPrefix(addr.toString()));
}

function hasLogAddress(address) {
  if (!address) {
    return false;
  }
  const list = Array.isArray(address) ? address : [address];
  return list.some(Boolean);
}

class LogFilter {
  constructor({ address, topics }, event, topicNetworkIds = []) {
    this.address = address;
    this.topics = topics;
    Reflect.defineProperty(this, 'event', { value: event }); // XXX: use defineProperty to avoid from JSON.stringify
    if (topicNetworkIds.some(ids => Array.isArray(ids) && ids.length > 0)) {
      Reflect.defineProperty(this, '_topicNetworkIds', { value: topicNetworkIds.map(ids => [...ids]) });
    }
  }

  /**
   * Collect base32 network IDs for every originally encoded topic retained in `mergedTopics`
   * (including inside OR topic arrays).
   * @private
   */
  _retainedTopicNetworkIds(mergedTopics) {
    if (!Array.isArray(this._topicNetworkIds) || !Array.isArray(mergedTopics)) {
      return [];
    }
    const retained = new Set();
    for (let i = 0; i < this._topicNetworkIds.length; i += 1) {
      const netIds = this._topicNetworkIds[i];
      if (!netIds || netIds.length === 0) {
        continue; // eslint-disable-line no-continue
      }
      const origTopic = this.topics[i];
      const curTopic = mergedTopics[i];
      const kept = curTopic === origTopic || (Array.isArray(curTopic) && curTopic.includes(origTopic));
      if (kept) {
        netIds.forEach(id => retained.add(id));
      }
    }
    return [...retained];
  }

  /**
   * Snapshot and validate the merged filter options. Returns synchronously when `conflux.networkId`
   * is configured so dispatch happens in the same tick without yielding before RPC formatting.
   * @private
   */
  _prepareFilter(options) {
    const { conflux } = this.event;
    const initialNetworkId = conflux.networkId;
    const mergedOptions = { ...this, ...options };
    if (Array.isArray(mergedOptions.address)) {
      mergedOptions.address = mergedOptions.address.map(a => (Buffer.isBuffer(a) ? Buffer.from(a) : a));
    } else if (Buffer.isBuffer(mergedOptions.address)) {
      mergedOptions.address = Buffer.from(mergedOptions.address);
    }
    if (Array.isArray(mergedOptions.topics)) {
      mergedOptions.topics = mergedOptions.topics.map(t => (Array.isArray(t) ? [...t] : t));
    }

    const retainedNetIds = this._retainedTopicNetworkIds(mergedOptions.topics);
    if (initialNetworkId !== undefined && initialNetworkId !== null) {
      assertArgNetworkIds(retainedNetIds, initialNetworkId);
      return { decodeNetworkId: initialNetworkId, filterOptions: mergedOptions };
    }

    const needsNetwork = retainedNetIds.length > 0
      || hasLogAddressPrefix(mergedOptions.address)
      || (!conflux.useHexAddressInParameter && hasLogAddress(mergedOptions.address));
    if (!needsNetwork) {
      return { decodeNetworkId: initialNetworkId, filterOptions: mergedOptions };
    }

    return conflux.cfx.getStatus().then(status => {
      assert(status && status.networkId !== undefined && status.networkId !== null, 'can not check the addresses, because the RPC does not return its networkId');
      const resolvedNetworkId = status.networkId;
      if (conflux.networkId !== undefined && conflux.networkId !== null) {
        assert(
          Number(conflux.networkId) === Number(resolvedNetworkId),
          'Conflux networkId changed while log filter was being prepared',
        );
      }
      assertArgNetworkIds(retainedNetIds, resolvedNetworkId);
      // Validate and format filter addresses using the resolved RPC network without mutating `conflux.networkId`.
      const formattedOptions = conflux._formatGetLogs(mergedOptions, resolvedNetworkId);
      return { decodeNetworkId: initialNetworkId, filterOptions: formattedOptions };
    });
  }

  async getLogs(options = {}) {
    const prepared = this._prepareFilter(options);
    const { decodeNetworkId, filterOptions } = typeof prepared.then === 'function' ? await prepared : prepared;
    const logs = await this.event.conflux.cfx.getLogs(filterOptions);

    logs.forEach(log => {
      log.arguments = this.event.decodeLog(log, { networkId: decodeNetworkId });
    });

    return logs;
  }

  async subscribeLogs(options = {}) {
    const prepared = this._prepareFilter(options);
    const { decodeNetworkId, filterOptions } = typeof prepared.then === 'function' ? await prepared : prepared;
    const subscription = await this.event.conflux.subscribeLogs(filterOptions);

    subscription.on('data', log => {
      log.arguments = this.event.decodeLog(log, { networkId: decodeNetworkId });
    });

    return subscription;
  }
}

module.exports = LogFilter;

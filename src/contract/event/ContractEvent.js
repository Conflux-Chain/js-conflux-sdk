const { assert } = require('../../util');
const format = require('../../util/format');
const callable = require('../../util/callable');
const EventCoder = require('./EventCoder');
const LogFilter = require('./LogFilter');

class ContractEvent extends EventCoder {
  constructor(fragment, contract, conflux) {
    super(fragment);
    this.contract = contract;
    this.conflux = conflux;

    return callable(this, this.call.bind(this));
  }

  call(...args) {
    const address = this.contract.address; // dynamic get `contract.address`
    assert(args.length === this.inputs.length, {
      message: 'length not match',
      expect: this.inputs.length,
      got: args.length,
      coder: this.fullName,
    });

    // Collect base32 network IDs per encoded topic so partial topic overrides still validate retained topics.
    const indexedTopics = [];
    const topicNetworkIds = [];
    this.inputs.forEach((component, index) => {
      if (component.indexed) {
        const coder = this.inputCoders[index];
        const value = args[index];
        if (value === null) {
          indexedTopics.push(null);
          topicNetworkIds.push([]);
        } else {
          const { value: encoded, networkIds } = this.contract._collectArgNetworkIds
            ? this.contract._collectArgNetworkIds(() => format.hex(coder.encodeTopic(value)))
            : { value: format.hex(coder.encodeTopic(value)), networkIds: [] };
          indexedTopics.push(encoded);
          topicNetworkIds.push(networkIds);
        }
      }
    });

    // anonymous events do not emit their signature as topics[0]
    const topics = this.anonymous ? indexedTopics : [this.signature, ...indexedTopics];
    const alignedTopicNetIds = this.anonymous ? topicNetworkIds : [[], ...topicNetworkIds];
    return new LogFilter({ address: [address], topics }, this, alignedTopicNetIds);
  }
}

module.exports = ContractEvent;

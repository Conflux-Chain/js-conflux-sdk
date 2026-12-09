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
    // anonymous events do not emit their signature as topics[0]
    const indexedTopics = this.encodeTopics(args);
    const topics = this.anonymous ? indexedTopics : [this.signature, ...indexedTopics];
    return new LogFilter({ address: [address], topics }, this);
  }
}

module.exports = ContractEvent;

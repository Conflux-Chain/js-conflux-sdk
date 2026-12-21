const callable = require('../../util/callable');
const MethodTransaction = require('./MethodTransaction');
const FunctionCoder = require('./FunctionCoder');

class ContractMethod extends FunctionCoder {
  constructor(fragment, contract, conflux) {
    super(fragment);
    this.contract = contract;
    this.conflux = conflux;

    return callable(this, this.call.bind(this));
  }

  call(...args) {
    const to = this.contract.address; // dynamic get `contract.address`
    const { value: data, networkIds } = this.contract._collectArgNetworkIds
      ? this.contract._collectArgNetworkIds(() => this.encodeData(args))
      : { value: this.encodeData(args), networkIds: [] };
    return new MethodTransaction({ to, data }, this, networkIds);
  }
}

module.exports = ContractMethod;

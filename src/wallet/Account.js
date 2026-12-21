const Transaction = require('../Transaction');
const PersonalMessage = require('../PersonalMessage');

/**
 * Account abstract class
 */
class Account {
  /**
   * @param {string} address
   */
  constructor(address) {
    this.address = address;
  }

  /**
   * @param {object} options
   * @return {Promise<import('../Transaction').Transaction>}
   */
  async signTransaction(options) {
    return new Transaction(options);
  }

  /**
   * Sign a message using the Conflux personal_sign prefix (`\x19Conflux Signed Message:\n<length>`).
   *
   * @param {string|Buffer} message
   * @return {Promise<import('../PersonalMessage').PersonalMessage>}
   */
  async signMessage(message) {
    return new PersonalMessage(message);
  }

  /**
   * @return {string} Address as string.
   */
  toString() {
    return this.address;
  }

  /**
   * @return {string} Address as JSON string.
   */
  toJSON() {
    return this.address;
  }
}

module.exports = Account;

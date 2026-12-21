const FunctionCoder = require('./FunctionCoder');

class ErrorCoder extends FunctionCoder {
  constructor() {
    super({ name: 'Error', inputs: [{ type: 'string', name: 'message' }] });
  }

  decodeError(error) {
    try {
      const hex = typeof error.data === 'string' && error.data.length >= this.signature.length
        ? `${error.data.slice(0, this.signature.length).toLowerCase()}${error.data.slice(this.signature.length)}`
        : error.data;
      const { message } = this.decodeData(hex);
      if (error instanceof Error) {
        error.message = message;
        return error;
      }
      const decoded = new Error(message);
      if (error.code !== undefined) {
        decoded.code = error.code;
      }
      if (error.data !== undefined) {
        decoded.data = error.data;
      }
      return decoded;
    } catch (e) {
      return error;
    }
  }
}

module.exports = ErrorCoder;

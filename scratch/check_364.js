const mongoose = require('mongoose');
const dotenv = require('dotenv');
dotenv.config();

async function check() {
  await mongoose.connect(process.env.MONGODB_URI);
  const Container = mongoose.connection.collection('containers');
  const res = await Container.find({
    $or: [
      { container: { $regex: '364', $options: 'i' } },
      { containerNumber: { $regex: '364', $options: 'i' } }
    ]
  }).toArray();
  console.log('Found containers:', res.length);
  for (const c of res) {
    console.log({
      _id: c._id,
      container: c.container,
      containerNumber: c.containerNumber,
      shippingLine: c.shippingLine,
      portDate: c.portDate,
      eta: c.eta,
      rawEta: c.rawEta,
      shippedTo: c.shippedTo,
      destination: c.destination,
      isDelivered: c.isDelivered,
      remarks: c.remarks
    });
  }
  await mongoose.disconnect();
}
check().catch(console.error);

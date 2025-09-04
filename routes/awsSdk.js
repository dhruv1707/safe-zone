import {
  PutObjectCommand,
  S3Client,
  GetObjectCommand,
  HeadObjectCommand,
} from "@aws-sdk/client-s3";

import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

export async function SendImageToS3(bucket, key, blobImage) {
  const client = new S3Client({
    region: process.env.REGION,
    credentials: {
      accessKeyId: process.env.ACCESS_KEY_ID,
      secretAccessKey: process.env.SECRET_ACCESS_KEY,
    },
  });
  const putCommand = new PutObjectCommand({
    Bucket: bucket,
    Key: key,
    Body: blobImage,
  });

  try {
    const response = await client.send(putCommand);
    console.log("Response: ", response);
    return response;
  } catch (error) {
    console.error("Error uploading the image to S3: ", error);
    return;
  }
}

export async function getImageFromS3(bucket, key) {
  const client = new S3Client({
    region: process.env.REGION,
    credentials: {
      accessKeyId: process.env.ACCESS_KEY_ID,
      secretAccessKey: process.env.SECRET_ACCESS_KEY,
    },
  });
  try {
    // HEAD to verify the object exists
    await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
  } catch (e) {
    // Not found → return null (or undefined) so callers can handle gracefully
    if (e.name === "NotFound" || e.$metadata?.httpStatusCode === 404)
      return null;
    throw e; // real error (permissions, region, creds, etc.)
  }
  const getCommand = new GetObjectCommand({
    Bucket: bucket,
    Key: key,
  });

  try {
    const signedURL = await getSignedUrl(client, getCommand, {
      expiresIn: 3600,
    });
    console.log("Signed url: ", signedURL);
    return signedURL;
  } catch (error) {
    console.error("Error getting the image from S3: ", error);
    return;
  }
}

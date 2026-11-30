import production from '../../config/production.json';
import {readRates} from '../../workers/exchange-rates/read.mjs';

export const onRequestGet = context => readRates(context, production);
